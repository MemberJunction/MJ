import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { IsPageEmbedRecipeKey, type MJArtifactRenditionEntity, type MJArtifactVersionEntity, type MJFileEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { FileStorageEngine } from '@memberjunction/storage';
import { StorageIdentity } from '../rest/StorageIdentity.js';
import { SnapshotDenial } from './SnapshotDenial.js';
import type { AssetBinding } from './ArtifactSnapshotSigner.js';

const ALLOWED_TYPES = {
    Image: ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'],
    Video: ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'],
    Audio: ['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/aac', 'audio/flac']
};


export async function RequirePublishedMedia(provider: IMetadataProvider, user: UserInfo,
    version: Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID' | 'ContentMode' | 'FileID' | 'MimeType' | 'ContentSizeBytes'>,
    type: string | undefined, occurrence = 'root', renditionID?: string): Promise<AssetBinding> {
    if ((type !== 'Image' && type !== 'Video' && type !== 'Audio') || version.ContentMode !== 'File' ||
        !version.FileID || !IsValidUUID(version.FileID) || !IsValidUUID(version.ID) || !IsValidUUID(version.ArtifactID) ||
        (renditionID !== undefined && !IsValidUUID(renditionID))) throw new SnapshotDenial('Unsupported published media.');
    const filter = "OutputArtifactVersionID='" + EscapeSQLString(version.ID) + "' AND FileID='" + EscapeSQLString(version.FileID) +
        "' AND Status='Published'" + (renditionID ? " AND ID='" + EscapeSQLString(renditionID) + "'" : '');
    const [renditions, files] = await RunView.FromMetadataProvider(provider).RunViews<MJArtifactRenditionEntity | MJFileEntity>([
        { EntityName: 'MJ: Artifact Renditions', ExtraFilter: filter, BypassCache: true, ResultType: 'simple',
          Fields: ['ID', 'FileID', 'RecipeKey', 'MediaKind', 'Status', 'OutputArtifactVersionID', 'SizeBytes'] },
        { EntityName: 'MJ: Files', ExtraFilter: "ID='" + EscapeSQLString(version.FileID) + "'", BypassCache: true, ResultType: 'simple',
          Fields: ['ID', 'Name', 'ContentType', 'ProviderID', 'ProviderKey', '__mj_UpdatedAt'] }
    ], user);
    if (!renditions.Success || !files.Success) throw new Error('Published media lookup failed.');
    const row = renditions.Results.length === 1 ? renditions.Results[0] as MJArtifactRenditionEntity : null;
    const file = files.Results.length === 1 ? files.Results[0] as MJFileEntity : null;
    const mime = file?.ContentType?.trim().toLowerCase();
    if (!row || !file?.ProviderKey || !mime || !ALLOWED_TYPES[type].includes(mime) || version.MimeType?.trim().toLowerCase() !== mime ||
        !UUIDsEqual(file.ID, version.FileID) || !UUIDsEqual(row.FileID, file.ID) || !UUIDsEqual(row.OutputArtifactVersionID, version.ID) ||
        row.MediaKind !== type || row.Status !== 'Published' || !IsValidUUID(row.ID) || IsPageEmbedRecipeKey(row.RecipeKey) ||
        (renditionID && !UUIDsEqual(row.ID, renditionID))) throw new SnapshotDenial('Media binding unavailable.');
    // A readable file row alone does not establish account or tracked-object access.
    const object = await FileStorageEngine.Instance.ResolveFileObject(file, user, 'Read', provider);
    if (!object) throw new Error('Unverified storage object.');
    if (object.ObjectKey !== file.ProviderKey) throw new SnapshotDenial('Media storage binding changed.');
    return { OccurrenceKey: occurrence, ArtifactID: version.ArtifactID, ArtifactVersionID: version.ID, RenditionID: row.ID,
        FileID: file.ID, Kind: type, ContentType: mime, SizeBytes: row.SizeBytes ?? version.ContentSizeBytes ?? null,
        StorageObjectDigest: StorageIdentity(file, object.Account.ID) };
}
