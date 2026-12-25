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
import { EscapeSQLString, IndexByUUID, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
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
    /** False when only version metadata has been loaded and `Content` will be fetched on demand. */
    ContentLoaded: boolean;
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

type ArtifactRowProjection = Pick<MJArtifactEntity, 'ID' | 'Name' | 'Description' | 'TypeID'> & {
    __mj_UpdatedAt?: string | Date;
};
type ArtifactTypeRowProjection = Pick<MJArtifactTypeEntity, 'ID' | 'Name' | 'DriverClass'>;
type ArtifactVersionRowProjection = Pick<
    MJArtifactVersionEntity,
    'ID' | 'ArtifactID' | 'VersionNumber' | 'Name' | 'Configuration'
> & {
    Content?: string | null;
    __mj_CreatedAt?: string | Date;
};

/** Query live `MJ: Artifacts` and `MJ: Artifact Types` through the supplied provider. */
export async function ListLiveArtifacts(
    provider: IMetadataProvider,
    options: ListLiveArtifactsOptions = {},
): Promise<LiveArtifactSummary[]> {
    const user = options.ContextUser ?? provider.CurrentUser;
    const rv = RunView.FromMetadataProvider(provider);
    const maxRows = Math.max(1, Math.min(200, options.MaxRows ?? DEFAULT_ARTIFACT_LIST_MAX_ROWS));
    const search = (options.SearchText ?? '').trim();
    const filterClauses: string[] = [];

    const typesRes = await rv.RunView<ArtifactTypeRowProjection>(
        {
            EntityName: 'MJ: Artifact Types',
            Fields: ['ID', 'Name', 'DriverClass'],
            ResultType: 'simple',
        },
        user,
    );
    if (!typesRes?.Success) {
        throw new Error(typesRes?.ErrorMessage || 'Failed to load MJ: Artifact Types.');
    }
    const typeRows = typesRes.Results ?? [];
    const typeById = IndexByUUID(typeRows);

    // Filter by matching TypeIDs in SQL before applying MaxRows so modality pages are never short-changed (M8)
    if (options.ModalityFilter && options.ModalityFilter !== 'all') {
        const matchingTypeIds = typeRows
            .filter((t) => ClassifyArtifactModality(t.Name ?? '', t.DriverClass ?? '') === options.ModalityFilter)
            .map((t) => t.ID)
            .filter((id) => IsValidUUID(id));
        if (matchingTypeIds.length === 0) {
            return [];
        }
        const idList = matchingTypeIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        filterClauses.push(`TypeID IN (${idList})`);
    }

    // Use cross-platform RunView UserSearchString so SQL Server and PostgreSQL escape LIKE wildcards natively (M8)
    const artifactsRes = await rv.RunView<ArtifactRowProjection>(
        {
            EntityName: 'MJ: Artifacts',
            Fields: ['ID', 'Name', 'Description', 'TypeID', '__mj_UpdatedAt'],
            ExtraFilter: filterClauses.length > 0 ? filterClauses.join(' AND ') : undefined,
            UserSearchString: search || undefined,
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: maxRows,
            ResultType: 'simple',
        },
        user,
    );
    if (!artifactsRes?.Success) {
        throw new Error(artifactsRes?.ErrorMessage || 'Failed to load MJ: Artifacts.');
    }

    const artifactRows = artifactsRes.Results ?? [];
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

/** Lazy-load full `Content` for a single `MJ: Artifact Versions` record by UUID (M8). */
export async function LoadArtifactVersionContent(
    provider: IMetadataProvider,
    versionId: string,
    contextUser?: UserInfo,
): Promise<{ Content: string; Configuration: string | null }> {
    if (!IsValidUUID(versionId)) {
        throw new Error(`Invalid Artifact Version ID "${versionId}": expected a UUID.`);
    }
    const user = contextUser ?? provider.CurrentUser;
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJArtifactVersionEntity, 'ID' | 'Content' | 'Configuration'>>(
        {
            EntityName: 'MJ: Artifact Versions',
            Fields: ['ID', 'Content', 'Configuration'],
            ExtraFilter: `ID = '${versionId}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        user,
    );
    if (!res?.Success || !res.Results?.length) {
        throw new Error(res?.ErrorMessage || `Artifact Version "${versionId}" was not found or is not readable.`);
    }
    const row = res.Results[0];
    return {
        Content: row.Content ?? '',
        Configuration: row.Configuration ?? null,
    };
}

/** Load a single live `MJ: Artifacts` record together with its version index, active version content, and Brand Kit. */
export async function LoadLiveArtifact(
    provider: IMetadataProvider,
    artifactId: string,
    options: { VersionNumber?: number; ContextUser?: UserInfo } = {},
): Promise<LoadedLiveArtifact> {
    if (!IsValidUUID(artifactId)) {
        throw new Error(`Invalid Artifact ID "${artifactId}": expected a UUID.`);
    }
    const user = options.ContextUser ?? provider.CurrentUser;
    const rv = RunView.FromMetadataProvider(provider);

    // Load artifact header, lightweight version metadata (without huge Content blobs), and types in one batch (M8)
    const [artifactRes, versionsRes, typesRes] = await rv.RunViews([
        {
            EntityName: 'MJ: Artifacts',
            Fields: ['ID', 'Name', 'Description', 'TypeID', '__mj_UpdatedAt'],
            ExtraFilter: `ID = '${artifactId}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        {
            EntityName: 'MJ: Artifact Versions',
            Fields: ['ID', 'ArtifactID', 'VersionNumber', 'Name', 'Configuration', '__mj_CreatedAt'],
            ExtraFilter: `ArtifactID = '${artifactId}'`,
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
    if (!typesRes?.Success) {
        throw new Error(typesRes?.ErrorMessage || 'Failed to load MJ: Artifact Types.');
    }

    const row = parseArtifactRow(artifactRes.Results[0]);
    const typeRows = (typesRes.Results ?? []).map(parseArtifactTypeRow);
    const matchedType = typeRows.find((t) => UUIDsEqual(t.ID, row.TypeID));
    const typeName = matchedType?.Name ?? 'Document';
    const driverClass = matchedType?.DriverClass ?? '';

    const versionRows = (versionsRes.Results ?? []).map(parseArtifactVersionRow);
    const versions: LiveArtifactVersionSummary[] = versionRows.map((v) => {
        const hasInlineContent = typeof v.Content === 'string';
        return {
            ID: v.ID,
            ArtifactID: v.ArtifactID,
            VersionNumber: v.VersionNumber,
            Name: v.Name ?? `v${v.VersionNumber}`,
            Content: hasInlineContent ? v.Content ?? '' : '',
            ContentLoaded: hasInlineContent,
            Configuration: v.Configuration ?? null,
            CreatedAt: v.__mj_CreatedAt ? String(v.__mj_CreatedAt) : '',
        };
    });

    const activeVersion =
        options.VersionNumber !== undefined
            ? versions.find((v) => v.VersionNumber === options.VersionNumber) ?? versions[0] ?? null
            : versions[0] ?? null;

    // Fetch full Content only for the active version if not already included
    if (activeVersion && !activeVersion.ContentLoaded && IsValidUUID(activeVersion.ID)) {
        const loaded = await LoadArtifactVersionContent(provider, activeVersion.ID, user);
        activeVersion.Content = loaded.Content;
        activeVersion.ContentLoaded = true;
        if (loaded.Configuration !== null) {
            activeVersion.Configuration = loaded.Configuration;
        }
    }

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

function asRecord(raw: unknown): Record<string, unknown> {
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

function parseArtifactRow(raw: unknown): ArtifactRowProjection {
    const r = asRecord(raw);
    return {
        ID: typeof r['ID'] === 'string' ? r['ID'] : '',
        Name: typeof r['Name'] === 'string' ? r['Name'] : '',
        Description: typeof r['Description'] === 'string' ? r['Description'] : null,
        TypeID: typeof r['TypeID'] === 'string' ? r['TypeID'] : '',
        __mj_UpdatedAt:
            typeof r['__mj_UpdatedAt'] === 'string' || r['__mj_UpdatedAt'] instanceof Date
                ? r['__mj_UpdatedAt']
                : undefined,
    };
}

function parseArtifactTypeRow(raw: unknown): ArtifactTypeRowProjection {
    const r = asRecord(raw);
    return {
        ID: typeof r['ID'] === 'string' ? r['ID'] : '',
        Name: typeof r['Name'] === 'string' ? r['Name'] : '',
        DriverClass: typeof r['DriverClass'] === 'string' ? r['DriverClass'] : null,
    };
}

function parseArtifactVersionRow(raw: unknown): ArtifactVersionRowProjection {
    const r = asRecord(raw);
    return {
        ID: typeof r['ID'] === 'string' ? r['ID'] : '',
        ArtifactID: typeof r['ArtifactID'] === 'string' ? r['ArtifactID'] : '',
        VersionNumber: typeof r['VersionNumber'] === 'number' ? r['VersionNumber'] : Number(r['VersionNumber'] ?? 1),
        Name: typeof r['Name'] === 'string' ? r['Name'] : null,
        Content: typeof r['Content'] === 'string' ? r['Content'] : undefined,
        Configuration: typeof r['Configuration'] === 'string' ? r['Configuration'] : null,
        __mj_CreatedAt:
            typeof r['__mj_CreatedAt'] === 'string' || r['__mj_CreatedAt'] instanceof Date
                ? r['__mj_CreatedAt']
                : undefined,
    };
}
