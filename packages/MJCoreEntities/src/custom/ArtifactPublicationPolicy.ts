import { IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import type { SnapshotPolicy } from '@memberjunction/artifacts-core';

export const PAGE_EMBED_RECIPE_PREFIX = 'page-embed:';
const blockPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** One reserved rendition per published version and case-insensitive block identity. */
export function BuildPageEmbedRecipeKey(pageVersionId: string, blockId: string): string {
    if (!IsValidUUID(pageVersionId) || typeof blockId !== 'string' || !blockPattern.test(blockId)) {
        throw new Error('A Page embed requires a version UUID and a valid block ID.');
    }
    return PAGE_EMBED_RECIPE_PREFIX + NormalizeUUID(pageVersionId) + ':' + blockId.toLowerCase();
}

/** Reserve the entire namespace, including malformed keys, from ordinary rendition writers. */
export function IsPageEmbedRecipeKey(recipeKey: string | null | undefined): boolean {
    return typeof recipeKey === 'string' && recipeKey.trimStart().toLowerCase().startsWith(PAGE_EMBED_RECIPE_PREFIX);
}

export function ParsePageEmbedRecipeKey(recipeKey: string | null | undefined): { PageVersionID: string; BlockID: string } | null {
    if (!recipeKey || !recipeKey.toLowerCase().startsWith(PAGE_EMBED_RECIPE_PREFIX)) return null;
    const parts = recipeKey.split(':');
    if (parts.length !== 3 || parts[1].length !== 36 || !IsValidUUID(parts[1]) || !blockPattern.test(parts[2])) return null;
    return { PageVersionID: parts[1], BlockID: parts[2] };
}

export interface ApprovedArtifactVersion {
    ArtifactID: string;
    ArtifactVersionID: string;
    VersionNumber: number;
    ContentHash: string | null;
    ContentDigest: string;
    RenditionID?: string;
    FileID?: string;
}

export interface ApprovedSnapshotSource {
    OccurrencePath: string;
    Kind: 'EntityView' | 'SavedQuery';
    SourceID: string;
    ApprovedColumns: string[];
    DefinitionDigest: string;
    AuthorizationDigest: string;
}

export interface ApprovedMediaBinding {
    OccurrenceKey: string;
    ArtifactID: string;
    ArtifactVersionID: string;
    RenditionID?: string;
    FileID: string;
    Kind: 'Image' | 'Video' | 'Audio';
    ContentType: string;
    StorageObjectDigest: string;
}

/** Server-owned EvidenceJSON. The server supplies its serialized render DTO as TModel. */
export interface ArtifactEmbedSnapshotEnvelope<TModel extends object = object> {
    Payload: {
        Approval: {
            SchemaVersion: 1;
            EnvironmentID: string;
            PageID: string;
            PageVersionID: string;
            BlockID: string;
            VariantKey: string | null;
            SpecDigest: string;
            BlockDigest: string;
            PublisherUserID: string;
            Audience: 'Public' | 'Both' | 'Authenticated';
            SnapshotPolicy?: SnapshotPolicy;
            Artifact: ApprovedArtifactVersion;
            NestedArtifacts: ApprovedArtifactVersion[];
            Sources: ApprovedSnapshotSource[];
            PolicyDigest: string;
        };
        State: 'Approved' | 'ReapprovalRequired';
        CapturedAt: string;
        CheckedAt: string;
        NextRefreshAt?: string;
        Model: TModel;
        Media: ApprovedMediaBinding[];
    };
    Signature: string;
}
