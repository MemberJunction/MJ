import { createHash } from 'node:crypto';
import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    IsPageEmbedRecipeKey,
    MJArtifactEntity,
    MJArtifactRenditionEntity,
    MJArtifactVersionEntity,
    MJEnvironmentEntityExtended,
    MJFileEntity,
    MJRecordLinkEntity,
    ParseRenditionDataPolicy,
    type RenditionDataPolicy,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

export type ServerMediaPublishTargetKind = 'Image' | 'Video' | 'Audio';

export interface ServerPublishMediaRenditionInput {
    SourceArtifactID: string;
    SourceArtifactVersionID: string;
    SourceFileID: string;
    RenditionID?: string | null;
    RecipeKey: string;
    TargetKind: ServerMediaPublishTargetKind;
    Format: string;
    MimeType: string;
    Title: string;
    Description?: string | null;
    EnvironmentID?: string | null;
    Width?: number | null;
    Height?: number | null;
    DurationSeconds?: number | null;
    SizeBytes?: number | null;
    EstimatedCost?: number | null;
    ContainsRestrictedData?: boolean;
    DataPolicyJSON?: string | null;
    EvidenceJSON?: string | null;
}

export interface ServerPublishMediaRenditionOutput {
    Success: boolean;
    ErrorMessage?: string;
    TargetKind: ServerMediaPublishTargetKind;
    Title: string;
    ChildArtifactID?: string;
    ChildArtifactVersionID?: string;
    ChildVersionNumber?: number;
    RenditionID?: string;
    RecordLinkID?: string;
    WasRepublish?: boolean;
}

const TARGET_TYPE_ID_BY_KIND: Record<ServerMediaPublishTargetKind, string> = {
    Image: '0C090C51-5A55-43C4-91B5-691D1A8D093B',
    Video: '2E8D6803-59AC-4810-9F7A-9F9B434F5B88',
    Audio: 'A1864E2D-D095-47B2-B9AB-7CA91C73EEFA',
};

const ALLOWED_TARGET_KINDS = new Set<ServerMediaPublishTargetKind>(['Image', 'Video', 'Audio']);

/** Preserve governance on republish, but only reuse file metadata for the same bytes. */
function copyPublishedCut(previous: MJArtifactRenditionEntity, next: MJArtifactRenditionEntity, fileID: string): void {
    next.ContainsRestrictedData = previous.ContainsRestrictedData;
    next.DataPolicyJSON = previous.DataPolicyJSON;
    if (!UUIDsEqual(previous.FileID, fileID)) return;
    next.EvidenceJSON = previous.EvidenceJSON;
    next.Width = previous.Width;
    next.Height = previous.Height;
    next.DurationSeconds = previous.DurationSeconds;
    next.SizeBytes = previous.SizeBytes;
    next.EstimatedCost = previous.EstimatedCost;
}

function sanitizeFileName(title: string, format: string): string {
    const raw = title
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-');
    let start = 0;
    while (start < raw.length && raw.charCodeAt(start) === 45) {
        start++;
    }
    let end = raw.length;
    while (end > start && raw.charCodeAt(end - 1) === 45) {
        end--;
    }
    const base = raw.slice(start, end).slice(0, 64) || 'media-cut';
    const ext = format.trim().toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
    return `${base}.${ext}`;
}

function unionRestrictedFields(
    a: RenditionDataPolicy['RestrictedFields'],
    b: RenditionDataPolicy['RestrictedFields'],
): RenditionDataPolicy['RestrictedFields'] {
    const byEntity = new Map<string, { EntityName: string; Fields?: Set<string> }>();
    for (const req of [...(a ?? []), ...(b ?? [])]) {
        const key = req.EntityName.trim().toLowerCase();
        if (!key) continue;
        const cur = byEntity.get(key);
        if (!cur) {
            byEntity.set(key, {
                EntityName: req.EntityName.trim(),
                Fields: req.Fields && req.Fields.length > 0 ? new Set(req.Fields) : undefined,
            });
        } else if (req.Fields && req.Fields.length > 0) {
            if (!cur.Fields) {
                cur.Fields = new Set(req.Fields);
            } else {
                for (const f of req.Fields) cur.Fields.add(f);
            }
        }
        // If req.Fields is omitted/empty, preserve cur.Fields so field-level entitlement checks are never dropped.
    }
    const result = Array.from(byEntity.values()).map((e) => ({
        EntityName: e.EntityName,
        ...(e.Fields ? { Fields: Array.from(e.Fields).sort() } : {}),
    }));
    return result.length > 0 ? result : undefined;
}

function mergePolicyJson(
    existingJson: string | null | undefined,
    incomingJson: string | null | undefined,
    isRestricted: boolean,
    existingWasRestricted: boolean,
): string | null {
    if (!isRestricted) {
        return null;
    }
    // Pass2-M5: Never let caller-supplied JSON weaken an existing fail-closed null policy!
    if (existingWasRestricted && (!existingJson || !existingJson.trim())) {
        return null;
    }
    const existingRaw = existingJson?.trim() ?? '';
    const existing = existingRaw ? ParseRenditionDataPolicy(existingRaw) : null;
    // Pass3-M2: If an existing non-empty policy is malformed, fail closed instead of replacing it with caller input.
    if (existingRaw && !existing) {
        return null;
    }
    const incoming = incomingJson ? ParseRenditionDataPolicy(incomingJson) : null;
    if (existing && !incoming) {
        return existingJson ?? null;
    }
    if (!existing && incoming) {
        const merged: RenditionDataPolicy = {
            ...incoming,
            PublisherPolicy: {
                ...(incoming.PublisherPolicy ?? {}),
                RequireGranteeEntitlement: true,
            },
        };
        return JSON.stringify(merged);
    }
    if (existing && incoming) {
        const forbid =
            existing.PublisherPolicy?.AllowWidening === false ||
            incoming.PublisherPolicy?.AllowWidening === false;
        const mergedFields = unionRestrictedFields(existing.RestrictedFields, incoming.RestrictedFields);
        // Pass3-M2: Existing PublisherPolicy is authoritative; caller input may only tighten (never loosen)
        // AllowedRoleNames, AllowedUserIDs, or AllowWidening.
        const mergedPublisherPolicy = {
            ...(existing.PublisherPolicy ?? {}),
            RequireGranteeEntitlement: true,
            ...(forbid ? { AllowWidening: false } : {}),
        };
        const merged: RenditionDataPolicy = {
            ...existing,
            ...(mergedFields ? { RestrictedFields: mergedFields } : {}),
            PublisherPolicy: mergedPublisherPolicy,
        };
        return JSON.stringify(merged);
    }
    return null;
}

/**
 * Server-side implementation of governed 1-click Media rendition publish (H3).
 * Verifies caller edit access on the source artifact, creates/updates the child artifact and
 * version as the caller, and persists `MJ: Artifact Renditions` under the system user with
 * `RequestedByUserID = caller.ID` so UI-only users succeed while `MJArtifactRenditionEntityServer`
 * enforces the full restricted-data entitlement guard on behalf of the caller.
 */
export async function ExecuteServerPublishMediaRendition(
    input: ServerPublishMediaRenditionInput,
    caller: UserInfo,
    provider: IMetadataProvider,
): Promise<ServerPublishMediaRenditionOutput> {
    const targetKind: ServerMediaPublishTargetKind = ALLOWED_TARGET_KINDS.has(input.TargetKind)
        ? input.TargetKind
        : 'Image';
    const cleanTitle = input.Title?.trim() || `Published ${targetKind}`;

    if (!IsValidUUID(input.SourceArtifactID) || !IsValidUUID(input.SourceArtifactVersionID) || !IsValidUUID(input.SourceFileID)) {
        return {
            Success: false,
            ErrorMessage: 'Valid SourceArtifactID, SourceArtifactVersionID, and SourceFileID UUIDs are required.',
            TargetKind: targetKind,
            Title: cleanTitle,
        };
    }
    const recipeKey = input.RecipeKey?.trim();
    if (IsPageEmbedRecipeKey(recipeKey)) {
        return { Success: false, ErrorMessage: 'Reserved rendition recipe.', TargetKind: targetKind, Title: cleanTitle };
    }
    if (!recipeKey || recipeKey.length > 128) {
        return {
            Success: false,
            ErrorMessage: 'RecipeKey must be between 1 and 128 characters.',
            TargetKind: targetKind,
            Title: cleanTitle,
        };
    }

    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return {
            Success: false,
            ErrorMessage: 'Server system user is unavailable to persist MJ: Artifact Renditions.',
            TargetKind: targetKind,
            Title: cleanTitle,
        };
    }

    // 1. Verify caller has Edit permission on the source Media artifact
    const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
        provider,
        input.SourceArtifactID,
        caller,
    );
    if (!perms.CanEdit) {
        return {
            Success: false,
            ErrorMessage: 'You do not have permission to publish renditions from this Media artifact.',
            TargetKind: targetKind,
            Title: cleanTitle,
        };
    }

    const artifactEntityInfo = provider.EntityByName('MJ: Artifacts');
    if (!artifactEntityInfo?.ID) {
        return {
            Success: false,
            ErrorMessage: "'MJ: Artifacts' entity metadata is unavailable.",
            TargetKind: targetKind,
            Title: cleanTitle,
        };
    }

    const rv = RunView.FromMetadataProvider(provider);

    // 1b. Pass2-H1: Verify SourceArtifactVersionID belongs to SourceArtifactID!
    const srcVerRes = await rv.RunView<{ ID: string; ArtifactID: string }>(
        {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ID = '${EscapeSQLString(input.SourceArtifactVersionID)}'`,
            Fields: ['ID', 'ArtifactID'],
            MaxRows: 1,
            ResultType: 'simple',
        },
        systemUser,
    );
    if (!srcVerRes.Success || !srcVerRes.Results?.[0]) {
        return {
            Success: false,
            ErrorMessage: `SourceArtifactVersionID '${input.SourceArtifactVersionID}' was not found.`,
            TargetKind: targetKind,
            Title: cleanTitle,
        };
    }
    if (!UUIDsEqual(srcVerRes.Results[0].ArtifactID, input.SourceArtifactID)) {
        return {
            Success: false,
            ErrorMessage: 'Access denied: SourceArtifactVersionID does not belong to SourceArtifactID.',
            TargetKind: targetKind,
            Title: cleanTitle,
        };
    }

    // 1c. Pass2-H1: Verify caller has read access to SourceFileID!
    const callerFile = await provider.GetEntityObject<MJFileEntity>('MJ: Files', caller);
    const canReadFile = await callerFile.Load(input.SourceFileID);
    if (!canReadFile) {
        return {
            Success: false,
            ErrorMessage: 'Access denied: caller cannot read the specified SourceFileID.',
            TargetKind: targetKind,
            Title: cleanTitle,
        };
    }

    // 2. Resolve EnvironmentID from input or source artifact (M13)
    let resolvedEnvId = input.EnvironmentID?.trim() || '';
    if (!resolvedEnvId) {
        const srcRes = await rv.RunView<{ EnvironmentID?: string | null }>(
            {
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `ID = '${EscapeSQLString(input.SourceArtifactID)}'`,
                Fields: ['EnvironmentID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            caller,
        );
        if (srcRes.Success && srcRes.Results?.[0]?.EnvironmentID) {
            resolvedEnvId = srcRes.Results[0].EnvironmentID.trim();
        }
    }
    const environmentId = resolvedEnvId || MJEnvironmentEntityExtended.DefaultEnvironmentID;

    // 3. Look up any existing rendition / published child artifact for this (SourceArtifactVersionID, RecipeKey)
    const rendFilter = input.RenditionID && IsValidUUID(input.RenditionID)
        ? `ID = '${EscapeSQLString(input.RenditionID)}'`
        : `SourceArtifactVersionID = '${EscapeSQLString(input.SourceArtifactVersionID)}' AND RecipeKey = '${EscapeSQLString(recipeKey)}'`;
    const existingRendRes = await rv.RunView<{
        ID: string;
        SourceArtifactVersionID?: string | null;
        FileID?: string | null;
        RecipeKey: string;
        OutputArtifactVersionID?: string | null;
        ContainsRestrictedData?: boolean;
        DataPolicyJSON?: string | null;
    }>(
        {
            EntityName: 'MJ: Artifact Renditions',
            ExtraFilter: rendFilter,
            BypassCache: true,
            Fields: ['ID', 'RecipeKey', 'SourceArtifactVersionID', 'FileID', 'OutputArtifactVersionID', 'ContainsRestrictedData', 'DataPolicyJSON'],
            OrderBy: '__mj_CreatedAt DESC',
            // A prior restricted cut must still participate in policy checks after repeated publications.
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        systemUser,
    );
    if (!existingRendRes.Success) {
        return {
            Success: false,
            ErrorMessage: existingRendRes.ErrorMessage || 'Failed querying existing MJ: Artifact Renditions.',
            TargetKind: targetKind,
            Title: cleanTitle,
        };
    }
    const existingRendRows = existingRendRes.Results ?? [];
    const existingRend = existingRendRows[0] ?? null;
    if (IsPageEmbedRecipeKey(existingRend?.RecipeKey)) {
        return { Success: false, ErrorMessage: 'Reserved rendition recipe.', TargetKind: targetKind, Title: cleanTitle };
    }
    // Pass2-H1: If caller supplied an explicit RenditionID, verify it exists, belongs to
    // SourceArtifactVersionID, and (if already bound to a FileID) matches SourceFileID!
    if (input.RenditionID && IsValidUUID(input.RenditionID)) {
        if (!existingRend) {
            return {
                Success: false,
                ErrorMessage: `RenditionID '${input.RenditionID}' was not found.`,
                TargetKind: targetKind,
                Title: cleanTitle,
            };
        }
        if (!existingRend.SourceArtifactVersionID || !IsValidUUID(existingRend.SourceArtifactVersionID)) {
            return {
                Success: false,
                ErrorMessage: 'Access denied: RenditionID has no valid owning SourceArtifactVersionID.',
                TargetKind: targetKind,
                Title: cleanTitle,
            };
        }
        if (!UUIDsEqual(existingRend.SourceArtifactVersionID, input.SourceArtifactVersionID)) {
            // Pass3-H1: A rendition stays tied to the version it was rendered on (e.g. v1) even after
            // subsequent Studio edits advance the artifact to v2+. Verify the rendition's version
            // belongs to the SAME SourceArtifactID so cross-artifact hijacks remain strictly blocked.
            const rendVerRes = await rv.RunView<{ ID: string; ArtifactID: string }>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ID = '${EscapeSQLString(existingRend.SourceArtifactVersionID)}'`,
                    Fields: ['ID', 'ArtifactID'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                systemUser,
            );
            const rendOwnerArtifactId = rendVerRes.Success ? rendVerRes.Results?.[0]?.ArtifactID : null;
            if (!rendOwnerArtifactId || !UUIDsEqual(rendOwnerArtifactId, input.SourceArtifactID)) {
                return {
                    Success: false,
                    ErrorMessage: 'Access denied: RenditionID does not belong to SourceArtifactID.',
                    TargetKind: targetKind,
                    Title: cleanTitle,
                };
            }
        }
        if (existingRend.FileID && !UUIDsEqual(existingRend.FileID, input.SourceFileID)) {
            return {
                Success: false,
                ErrorMessage: 'Access denied: SourceFileID does not match the persisted FileID on RenditionID.',
                TargetKind: targetKind,
                Title: cleanTitle,
            };
        }
    }
    const existingRestricted = existingRendRows.some((r) => Boolean(r.ContainsRestrictedData));

    // Check if an existing published child artifact exists via existing rendition or Record Links
    let existingChildArtifactId: string | null = null;
    if (existingRend?.OutputArtifactVersionID && IsValidUUID(existingRend.OutputArtifactVersionID)) {
        const verRes = await rv.RunView<{ ArtifactID?: string | null }>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ID = '${EscapeSQLString(existingRend.OutputArtifactVersionID)}'`,
                Fields: ['ArtifactID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            caller,
        );
        if (verRes.Success && verRes.Results?.[0]?.ArtifactID) {
            existingChildArtifactId = verRes.Results[0].ArtifactID;
        }
    }

    let createdArtifact: MJArtifactEntity | null = null;
    let createdVersion: MJArtifactVersionEntity | null = null;
    let createdRendition: MJArtifactRenditionEntity | null = null;
    let priorRenditionState: {
        FileID: string | null;
        OutputArtifactVersionID: string | null;
        Status: MJArtifactRenditionEntity['Status'];
        ContainsRestrictedData: boolean;
        DataPolicyJSON: string | null;
        EvidenceJSON: string | null;
        CompletedAt: Date | null;
    } | null = null;
    let updatedRendition: MJArtifactRenditionEntity | null = null;

    const rollback = async (): Promise<void> => {
        try {
            if (createdRendition) {
                await createdRendition.Delete();
            } else if (updatedRendition && priorRenditionState) {
                updatedRendition.FileID = priorRenditionState.FileID;
                updatedRendition.OutputArtifactVersionID = priorRenditionState.OutputArtifactVersionID;
                updatedRendition.Status = priorRenditionState.Status;
                updatedRendition.ContainsRestrictedData = priorRenditionState.ContainsRestrictedData;
                updatedRendition.DataPolicyJSON = priorRenditionState.DataPolicyJSON;
                updatedRendition.EvidenceJSON = priorRenditionState.EvidenceJSON;
                updatedRendition.CompletedAt = priorRenditionState.CompletedAt;
                await updatedRendition.Save();
            }
        } catch {
            // Best-effort rollback
        }
        try {
            if (createdVersion) await createdVersion.Delete();
        } catch {
            // Best-effort rollback
        }
        try {
            if (createdArtifact) await createdArtifact.Delete();
        } catch {
            // Best-effort rollback
        }
    };

    try {
        let childArtifactId = existingChildArtifactId;
        let nextVersionNumber = 1;
        const wasRepublish = Boolean(childArtifactId);

        if (!childArtifactId) {
            const art = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', caller);
            art.NewRecord();
            art.Name = cleanTitle;
            art.Description = input.Description?.trim() || `Published ${targetKind} cut (${recipeKey})`;
            art.TypeID = TARGET_TYPE_ID_BY_KIND[targetKind];
            art.EnvironmentID = environmentId;
            art.UserID = caller.ID;
            art.Visibility = 'Always';
            const artSaved = await art.Save();
            if (!artSaved) {
                return {
                    Success: false,
                    ErrorMessage: art.LatestResult?.CompleteMessage || 'Failed creating published child artifact.',
                    TargetKind: targetKind,
                    Title: cleanTitle,
                };
            }
            createdArtifact = art;
            childArtifactId = art.ID;
        } else {
            const maxVerRes = await rv.RunView<{ VersionNumber: number }>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID = '${EscapeSQLString(childArtifactId)}'`,
                    OrderBy: 'VersionNumber DESC',
                    Fields: ['VersionNumber'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                caller,
            );
            if (!maxVerRes.Success) {
                return {
                    Success: false,
                    ErrorMessage: maxVerRes.ErrorMessage || 'Failed querying child artifact versions.',
                    TargetKind: targetKind,
                    Title: cleanTitle,
                };
            }
            nextVersionNumber = (maxVerRes.Results?.[0]?.VersionNumber ?? 0) + 1;
        }

        // 4. Create published child MJ: Artifact Versions row as caller
        const ver = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', caller);
        ver.NewRecord();
        ver.ArtifactID = childArtifactId;
        ver.VersionNumber = nextVersionNumber;
        ver.Name = cleanTitle;
        ver.Description = input.Description?.trim() || `Published from Media Production (${recipeKey})`;
        ver.UserID = caller.ID;
        ver.ContentMode = 'File';
        ver.FileID = input.SourceFileID;
        ver.MimeType = input.MimeType?.trim() || 'application/octet-stream';
        ver.FileName = sanitizeFileName(cleanTitle, input.Format);
        const verSaved = await ver.Save();
        if (!verSaved) {
            await rollback();
            return {
                Success: false,
                ErrorMessage: ver.LatestResult?.CompleteMessage || 'Failed saving published child artifact version.',
                TargetKind: targetKind,
                Title: cleanTitle,
            };
        }
        createdVersion = ver;

        // 5. Upsert MJ: Artifact Renditions as SystemUser with RequestedByUserID = caller.ID (H3)
        //    MJArtifactRenditionEntityServer resolves RequestedByUserID as the effective actor and enforces full entitlement checks!
        let rend = await provider.GetEntityObject<MJArtifactRenditionEntity>('MJ: Artifact Renditions', systemUser);
        if (existingRend?.ID) {
            const loaded = await rend.Load(existingRend.ID);
            if (!loaded || IsPageEmbedRecipeKey(rend.RecipeKey)) {
                await rollback();
                return {
                    Success: false,
                    ErrorMessage: `Failed loading existing MJ: Artifact Renditions '${existingRend.ID}'.`,
                    TargetKind: targetKind,
                    Title: cleanTitle,
                };
            }
            priorRenditionState = {
                FileID: rend.FileID,
                OutputArtifactVersionID: rend.OutputArtifactVersionID,
                Status: rend.Status,
                ContainsRestrictedData: Boolean(rend.ContainsRestrictedData),
                DataPolicyJSON: rend.DataPolicyJSON ?? null,
                EvidenceJSON: rend.EvidenceJSON ?? null,
                CompletedAt: rend.CompletedAt ?? null,
            };
        }
        // Published output bindings are immutable. An older Page or guest grant can still be serving that version.
        const pinned = existingRend && rend.Status === 'Published' && !!rend.OutputArtifactVersionID &&
            !UUIDsEqual(rend.OutputArtifactVersionID, ver.ID);
        if (!existingRend || pinned) {
            const previous = pinned ? rend : null;
            if (previous) rend = await provider.GetEntityObject<MJArtifactRenditionEntity>('MJ: Artifact Renditions', systemUser);
            rend.NewRecord();
            rend.SourceArtifactVersionID = previous?.SourceArtifactVersionID ?? input.SourceArtifactVersionID;
            rend.RecipeKey = previous?.RecipeKey ?? recipeKey;
            rend.InputDigest = createHash('sha256')
                .update([NormalizeUUID(rend.SourceArtifactVersionID), rend.RecipeKey, NormalizeUUID(input.SourceFileID), NormalizeUUID(ver.ID)].join(':'))
                .digest('hex');
            if (previous) copyPublishedCut(previous, rend, input.SourceFileID);
            rend.MediaKind = targetKind;
            rend.Format = input.Format?.trim() || 'bin';
        }

        const priorRenditionRestricted = existingRestricted || Boolean(rend.ContainsRestrictedData);
        const effectiveRestricted = priorRenditionRestricted || Boolean(input.ContainsRestrictedData);
        rend.RequestedByUserID = caller.ID;
        rend.FileID = input.SourceFileID;
        rend.OutputArtifactVersionID = ver.ID;
        rend.Status = 'Published';
        if (input.Width != null) rend.Width = input.Width;
        if (input.Height != null) rend.Height = input.Height;
        if (input.DurationSeconds != null) rend.DurationSeconds = Number(input.DurationSeconds.toFixed(3));
        if (input.SizeBytes != null) rend.SizeBytes = input.SizeBytes;
        if (input.EstimatedCost != null) rend.EstimatedCost = input.EstimatedCost;
        rend.ContainsRestrictedData = effectiveRestricted;
        rend.DataPolicyJSON = mergePolicyJson(rend.DataPolicyJSON, input.DataPolicyJSON, effectiveRestricted, priorRenditionRestricted);
        if (input.EvidenceJSON) {
            rend.EvidenceJSON = input.EvidenceJSON;
        }
        rend.CompletedAt = new Date();

        const rendSaved = await rend.Save();
        if (!rendSaved) {
            await rollback();
            return {
                Success: false,
                ErrorMessage: rend.LatestResult?.CompleteMessage || 'MJ: Artifact Renditions save was refused.',
                TargetKind: targetKind,
                Title: cleanTitle,
            };
        }
        if (existingRend && !pinned) {
            updatedRendition = rend;
        } else {
            createdRendition = rend;
        }

        // 6. Ensure MJ: Record Links (DerivedFrom -> source Media artifact)
        let recordLinkId: string | undefined;
        const linkCheck = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Record Links',
                ExtraFilter: `SourceEntityID = '${EscapeSQLString(artifactEntityInfo.ID)}' AND SourceRecordID = '${EscapeSQLString(childArtifactId)}' AND TargetEntityID = '${EscapeSQLString(artifactEntityInfo.ID)}' AND TargetRecordID = '${EscapeSQLString(input.SourceArtifactID)}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            caller,
        );
        if (linkCheck.Success && linkCheck.Results?.[0]?.ID) {
            recordLinkId = linkCheck.Results[0].ID;
        } else {
            const rl = await provider.GetEntityObject<MJRecordLinkEntity>('MJ: Record Links', systemUser);
            rl.NewRecord();
            rl.SourceEntityID = artifactEntityInfo.ID;
            rl.SourceRecordID = childArtifactId;
            rl.TargetEntityID = artifactEntityInfo.ID;
            rl.TargetRecordID = input.SourceArtifactID;
            rl.LinkType = 'DerivedFrom';
            rl.Metadata = JSON.stringify({ PublishedFrom: 'MediaStudio', TargetKind: targetKind, RecipeKey: recipeKey });
            const rlSaved = await rl.Save();
            if (rlSaved) {
                recordLinkId = rl.ID;
            }
        }

        return {
            Success: true,
            TargetKind: targetKind,
            Title: cleanTitle,
            ChildArtifactID: childArtifactId,
            ChildArtifactVersionID: ver.ID,
            ChildVersionNumber: nextVersionNumber,
            RenditionID: rend.ID,
            RecordLinkID: recordLinkId,
            WasRepublish: wasRepublish,
        };
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`[PublishMediaRendition] Unexpected error: ${msg}`);
        await rollback();
        return {
            Success: false,
            ErrorMessage: msg,
            TargetKind: targetKind,
            Title: cleanTitle,
        };
    }
}
