import { CompositeKey, IMetadataProvider, RunView } from '@memberjunction/core';
import type { MJArtifactEntity, MJArtifactRenditionEntity, MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';

export type LibraryArtifact = Pick<MJArtifactEntity, 'ID' | 'Name' | 'Type'>;
export type LibraryVersion = Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID' | 'VersionNumber'>;
export type LibraryRendition = Pick<MJArtifactRenditionEntity, 'ID' | 'OutputArtifactVersionID' | 'Format' | 'MediaKind' | 'Status'>;

const SEARCH_PAGE_SIZE = 20; // Keep each picker request small. The next key remains available through Load more.

export async function SearchLibrary(provider: IMetadataProvider, search: string, afterID?: string) {
    const result = await RunView.FromMetadataProvider(provider).RunView<LibraryArtifact>({
        EntityName: 'MJ: Artifacts', ResultType: 'simple', Fields: ['ID', 'Name', 'Type'],
        UserSearchString: search.trim() || undefined, OrderBy: 'ID', BypassCache: true,
        MaxRows: SEARCH_PAGE_SIZE, AfterKey: afterID ? CompositeKey.FromID(afterID) : undefined,
    }, provider.CurrentUser);
    if (!result.Success) throw new Error('Library search unavailable.');
    return { Results: result.Results, More: result.Results.length === SEARCH_PAGE_SIZE };
}

/** Re-resolve existing and dropped references under this provider. Never project content, files or storage URLs into the picker. */
export async function LoadArtifactSource(provider: IMetadataProvider, id: string) {
    if (!IsValidUUID(id)) throw new Error('Invalid artifact ID.');
    const [artifacts, versions] = await RunView.FromMetadataProvider(provider).RunViews<LibraryArtifact | LibraryVersion>([
        {
            EntityName: 'MJ: Artifacts', ResultType: 'simple', Fields: ['ID', 'Name', 'Type'], BypassCache: true,
            ExtraFilter: "ID='" + EscapeSQLString(id) + "'",
        },
        {
            EntityName: 'MJ: Artifact Versions', ResultType: 'simple', Fields: ['ID', 'ArtifactID', 'VersionNumber'],
            ExtraFilter: "ArtifactID='" + EscapeSQLString(id) + "'", OrderBy: 'VersionNumber DESC', BypassCache: true, IgnoreMaxRows: true,
        },
    ], provider.CurrentUser);
    const artifact = artifacts.Results?.[0];
    if (!artifacts.Success || !versions.Success || !artifact || !('Name' in artifact) || !UUIDsEqual(id, artifact.ID)) {
        throw new Error('Artifact unavailable.');
    }
    const allowed = versions.Results.filter((row): row is LibraryVersion => 'ArtifactID' in row && UUIDsEqual(row.ArtifactID, id));
    return { Artifact: artifact, Versions: allowed };
}

export async function LoadPublishedRenditions(provider: IMetadataProvider, versionID: string, mediaType: LibraryArtifact['Type']) {
    if (!IsValidUUID(versionID)) throw new Error('Invalid version ID.');
    const result = await RunView.FromMetadataProvider(provider).RunView<LibraryRendition>({
        EntityName: 'MJ: Artifact Renditions', ResultType: 'simple', Fields: ['ID', 'OutputArtifactVersionID', 'Format', 'MediaKind', 'Status'],
        ExtraFilter: "OutputArtifactVersionID='" + EscapeSQLString(versionID) + "' AND Status='Published'", BypassCache: true,
    }, provider.CurrentUser);
    if (!result.Success) throw new Error('Published renditions unavailable.');
    return result.Results.filter(row => UUIDsEqual(row.OutputArtifactVersionID, versionID) && row.MediaKind === mediaType && row.Status === 'Published');
}
