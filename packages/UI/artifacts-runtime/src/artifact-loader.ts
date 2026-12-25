/**
 * L3 multi-provider MemberJunction Artifact, Version, and Brand Kit loader.
 * Zero Angular, zero React — uses `RunView.FromMetadataProvider(provider)` exclusively.
 */

import {
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    BrandKitEngine,
    type MJArtifactEntity,
    type MJArtifactTypeEntity,
    type MJArtifactVersionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import type { ArtifactBrandKitTokens } from '@memberjunction/artifacts-core';

export type ArtifactRenderModality =
    | 'doc'
    | 'sheet'
    | 'slide-deck'
    | 'whiteboard'
    | 'html'
    | 'json'
    | 'code';

export interface LiveArtifactSummary {
    ID: string;
    Name: string;
    Description: string;
    TypeID: string;
    TypeName: string;
    DriverClass: string;
    Modality: ArtifactRenderModality;
    UpdatedAt: string;
}

export interface LiveArtifactVersionSummary {
    ID: string;
    ArtifactID: string;
    VersionNumber: number;
    Name: string;
    Content: string;
    Configuration: string | null;
    CreatedAt: string;
}

export interface LoadedLiveArtifact {
    Artifact: LiveArtifactSummary;
    Versions: LiveArtifactVersionSummary[];
    ActiveVersion: LiveArtifactVersionSummary | null;
    BrandKit: ArtifactBrandKitTokens | null;
}

export interface ListLiveArtifactsOptions {
    SearchText?: string;
    ModalityFilter?: ArtifactRenderModality | 'all';
    MaxRows?: number;
    ContextUser?: UserInfo;
}

const DEFAULT_ARTIFACT_LIST_MAX_ROWS = 100; // Initial browser list page cap when caller omits MaxRows

/** Classify an MJ Artifact's type/driver/content into a canonical L0/L1 rendering modality. */
export function ClassifyArtifactModality(
    typeName: string,
    driverClass: string,
    sampleContent?: string,
): ArtifactRenderModality {
    const t = (typeName ?? '').trim().toLowerCase();
    const d = (driverClass ?? '').trim().toLowerCase();

    if (d.includes('slidedeck') || t.includes('presentation') || t.includes('slide')) {
        return 'slide-deck';
    }
    if (d.includes('spreadsheet') || t.includes('spreadsheet') || t.includes('sheet')) {
        return 'sheet';
    }
    if (d.includes('whiteboard') || t.includes('whiteboard')) {
        return 'whiteboard';
    }
    if (d.includes('markdown') || t === 'document' || t.includes('markdown') || t.includes('doc')) {
        return 'doc';
    }
    if (d.includes('html') || t === 'html') {
        return 'html';
    }
    if (d.includes('json') || t === 'json') {
        return 'json';
    }

    const trimmed = (sampleContent ?? '').trim();
    if (trimmed.startsWith('{')) {
        if (trimmed.includes('"Slides"') && trimmed.includes('"DeckID"')) return 'slide-deck';
        if (trimmed.includes('"Worksheets"') && trimmed.includes('"WorkbookID"')) return 'sheet';
        if (trimmed.includes('"pages"') && trimmed.includes('"items"')) return 'whiteboard';
        return 'json';
    }
    return 'doc';
}

/** Query live `MJ: Artifacts` and `MJ: Artifact Types` through the supplied provider. */
export async function ListLiveArtifacts(
    provider: IMetadataProvider,
    options: ListLiveArtifactsOptions = {},
): Promise<LiveArtifactSummary[]> {
    const user = options.ContextUser ?? provider.CurrentUser;
    const rv = RunView.FromMetadataProvider(provider);
    const maxRows = options.MaxRows ?? DEFAULT_ARTIFACT_LIST_MAX_ROWS;
    const search = (options.SearchText ?? '').trim();
    const extraFilter = search
        ? `Name LIKE '%${EscapeSQLString(search)}%' OR Description LIKE '%${EscapeSQLString(search)}%'`
        : undefined;

    const [typesRes, artifactsRes] = await rv.RunViews([
        {
            EntityName: 'MJ: Artifact Types',
            Fields: ['ID', 'Name', 'DriverClass'],
            ResultType: 'simple',
        },
        {
            EntityName: 'MJ: Artifacts',
            Fields: ['ID', 'Name', 'Description', 'TypeID', '__mj_UpdatedAt'],
            ExtraFilter: extraFilter,
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: maxRows,
            ResultType: 'simple',
        },
    ], user);

    if (!typesRes?.Success) {
        throw new Error(typesRes?.ErrorMessage || 'Failed to load MJ: Artifact Types.');
    }
    if (!artifactsRes?.Success) {
        throw new Error(artifactsRes?.ErrorMessage || 'Failed to load MJ: Artifacts.');
    }

    const typeRows = (typesRes.Results ?? []) as unknown as Array<Pick<MJArtifactTypeEntity, 'ID' | 'Name' | 'DriverClass'>>;
    const artifactRows = (artifactsRes.Results ?? []) as unknown as Array<
        Pick<MJArtifactEntity, 'ID' | 'Name' | 'Description' | 'TypeID'> & { __mj_UpdatedAt?: string | Date }
    >;

    const typeById = IndexByUUID(typeRows);
    const summaries: LiveArtifactSummary[] = [];
    for (const row of artifactRows) {
        const typeRow = typeById.Get(row.TypeID);
        const typeName = typeRow?.Name ?? 'Document';
        const driverClass = typeRow?.DriverClass ?? '';
        const modality = ClassifyArtifactModality(typeName, driverClass);
        if (options.ModalityFilter && options.ModalityFilter !== 'all' && modality !== options.ModalityFilter) {
            continue;
        }
        summaries.push({
            ID: row.ID,
            Name: row.Name,
            Description: row.Description ?? '',
            TypeID: row.TypeID,
            TypeName: typeName,
            DriverClass: driverClass,
            Modality: modality,
            UpdatedAt: row.__mj_UpdatedAt ? String(row.__mj_UpdatedAt) : '',
        });
    }
    return summaries;
}

/** Load a single live `MJ: Artifacts` record together with its `MJ: Artifact Versions` and optional Brand Kit. */
export async function LoadLiveArtifact(
    provider: IMetadataProvider,
    artifactId: string,
    options: { VersionNumber?: number; ContextUser?: UserInfo } = {},
): Promise<LoadedLiveArtifact> {
    const user = options.ContextUser ?? provider.CurrentUser;
    const rv = RunView.FromMetadataProvider(provider);
    const safeId = EscapeSQLString(artifactId);

    const [artifactRes, versionsRes, typesRes] = await rv.RunViews([
        {
            EntityName: 'MJ: Artifacts',
            Fields: ['ID', 'Name', 'Description', 'TypeID', '__mj_UpdatedAt'],
            ExtraFilter: `ID = '${safeId}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        {
            EntityName: 'MJ: Artifact Versions',
            Fields: ['ID', 'ArtifactID', 'VersionNumber', 'Name', 'Content', 'Configuration', '__mj_CreatedAt'],
            ExtraFilter: `ArtifactID = '${safeId}'`,
            OrderBy: 'VersionNumber DESC',
            ResultType: 'simple',
        },
        {
            EntityName: 'MJ: Artifact Types',
            Fields: ['ID', 'Name', 'DriverClass'],
            ResultType: 'simple',
        },
    ], user);

    if (!artifactRes?.Success || !artifactRes.Results?.length) {
        throw new Error(artifactRes?.ErrorMessage || `Artifact "${artifactId}" was not found or is not readable.`);
    }
    if (!versionsRes?.Success) {
        throw new Error(versionsRes?.ErrorMessage || `Failed to load versions for artifact "${artifactId}".`);
    }

    const row = artifactRes.Results[0] as unknown as Pick<MJArtifactEntity, 'ID' | 'Name' | 'Description' | 'TypeID'> & {
        __mj_UpdatedAt?: string | Date;
    };
    const typeRows = (typesRes?.Results ?? []) as unknown as Array<Pick<MJArtifactTypeEntity, 'ID' | 'Name' | 'DriverClass'>>;
    const matchedType = typeRows.find((t) => UUIDsEqual(t.ID, row.TypeID));
    const typeName = matchedType?.Name ?? 'Document';
    const driverClass = matchedType?.DriverClass ?? '';

    const versionRows = (versionsRes.Results ?? []) as unknown as Array<
        Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID' | 'VersionNumber' | 'Name' | 'Content' | 'Configuration'> & {
            __mj_CreatedAt?: string | Date;
        }
    >;
    const versions: LiveArtifactVersionSummary[] = versionRows.map((v) => ({
        ID: v.ID,
        ArtifactID: v.ArtifactID,
        VersionNumber: v.VersionNumber,
        Name: v.Name ?? `v${v.VersionNumber}`,
        Content: v.Content ?? '',
        Configuration: v.Configuration ?? null,
        CreatedAt: v.__mj_CreatedAt ? String(v.__mj_CreatedAt) : '',
    }));

    const activeVersion =
        options.VersionNumber !== undefined
            ? versions.find((v) => v.VersionNumber === options.VersionNumber) ?? versions[0] ?? null
            : versions[0] ?? null;

    const modality = ClassifyArtifactModality(typeName, driverClass, activeVersion?.Content);
    const brandKit = await ResolveBrandKitFromConfiguration(provider, activeVersion?.Configuration ?? null, user);

    return {
        Artifact: {
            ID: row.ID,
            Name: row.Name,
            Description: row.Description ?? '',
            TypeID: row.TypeID,
            TypeName: typeName,
            DriverClass: driverClass,
            Modality: modality,
            UpdatedAt: row.__mj_UpdatedAt ? String(row.__mj_UpdatedAt) : '',
        },
        Versions: versions,
        ActiveVersion: activeVersion,
        BrandKit: brandKit,
    };
}

/** Resolve an `MJ: Brand Kits` snapshot (if referenced in artifact configuration) into pure L0 tokens. */
export async function ResolveBrandKitFromConfiguration(
    provider: IMetadataProvider,
    configurationJson: string | null,
    contextUser?: UserInfo,
): Promise<ArtifactBrandKitTokens | null> {
    if (!configurationJson) {
        return null;
    }
    let parsed: Record<string, unknown>;
    try {
        const raw: unknown = JSON.parse(configurationJson);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return null;
        }
        parsed = raw as Record<string, unknown>;
    } catch {
        return null;
    }

    const brandKitId = typeof parsed['BrandKitID'] === 'string' ? parsed['BrandKitID'].trim() : '';
    const brandKitVersionId = typeof parsed['BrandKitVersionID'] === 'string' ? parsed['BrandKitVersionID'].trim() : '';
    if (!brandKitId && !brandKitVersionId) {
        return null;
    }

    try {
        const engine = BrandKitEngine.GetProviderInstance(provider, BrandKitEngine) as BrandKitEngine;
        await engine.Config(false, contextUser ?? provider.CurrentUser, provider);
        const resolved = await engine.ResolveBrandKit({
            brandKitId: brandKitId || undefined,
            brandKitVersionId: brandKitVersionId || undefined,
        });
        if (!resolved) {
            return null;
        }
        const palette = resolved.Style?.Palette ?? [];
        const typography = resolved.Style?.Typography ?? [];
        const findColor = (...aliases: string[]): string | undefined => {
            const lowerAliases = aliases.map((a) => a.toLowerCase());
            const entry = palette.find((c) => lowerAliases.includes((c.Name ?? '').trim().toLowerCase()));
            return entry?.Value;
        };
        const findFont = (...roles: string[]): string | undefined => {
            const lowerRoles = roles.map((r) => r.toLowerCase());
            const entry = typography.find((t) => lowerRoles.includes((t.Role ?? '').trim().toLowerCase()));
            return entry?.FontFamily;
        };
        return {
            BrandName: resolved.Brand?.Name ?? resolved.BrandKit?.Name ?? undefined,
            BrandKitID: resolved.BrandKit?.ID,
            BrandKitVersionID: resolved.BrandKitVersion?.ID,
            PrimaryColor: findColor('primary', 'brand'),
            AccentColor: findColor('accent', 'secondary'),
            BackgroundColor: findColor('background', 'canvas'),
            SurfaceColor: findColor('surface', 'card'),
            TextColor: findColor('text', 'foreground', 'ink'),
            MutedTextColor: findColor('muted', 'text-secondary', 'secondary-text'),
            HeadingFont: findFont('headline', 'heading', 'display', 'title'),
            BodyFont: findFont('body', 'copy', 'text'),
            CardRadiusPx: resolved.WebTokens?.BorderRadiusPx,
        };
    } catch {
        return null;
    }
}
