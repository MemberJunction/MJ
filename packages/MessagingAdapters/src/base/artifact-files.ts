/**
 * @module @memberjunction/messaging-adapters
 * @description Finds the file exporter of an artifact by the driver class of its MJ Explorer viewer,
 * and lists or makes the artifact's files with it.
 */

import { LogError, Metadata, UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { ArtifactFile, ArtifactFileSource, ArtifactFileType, BaseArtifactFileExporter } from './artifact-file-exporter.js';
import { LoadLatestArtifact, ResolveViewerDriverClass } from './artifact-source.js';
// The exporters of this package register themselves when their modules load.
import './component-artifact-file-exporter.js';
import './data-artifact-file-exporter.js';
import './markdown-artifact-file-exporter.js';
import './slide-deck-artifact-file-exporter.js';
import './spreadsheet-artifact-file-exporter.js';
import './stored-file-artifact-file-exporter.js';
import './text-artifact-file-exporters.js';

/** An artifact with the exporter that makes its files. */
interface ArtifactExport {
    Exporter: BaseArtifactFileExporter;
    Source: ArtifactFileSource;
}

/**
 * The file types the user can get for the artifact, read with the user's permissions.
 *
 * @returns The types, or an empty list when the artifact cannot be read or has no exporter.
 */
export async function ListArtifactFileTypes(artifactId: string, contextUser: UserInfo): Promise<ArtifactFileType[]> {
    try {
        const found = await findArtifactExport(artifactId, contextUser);
        return found ? await found.Exporter.FileTypes(found.Source, contextUser) : [];
    } catch (error) {
        LogError(`Could not list the file types of artifact ${artifactId}`, undefined, error);
        return [];
    }
}

/**
 * Makes the file of the given type for the artifact, with the user's permissions.
 *
 * @returns The file, or `null` when the artifact does not offer the type or the file cannot be made.
 */
export async function BuildArtifactFile(artifactId: string, fileTypeKey: string, contextUser: UserInfo): Promise<ArtifactFile | null> {
    try {
        const found = await findArtifactExport(artifactId, contextUser);
        const fileTypes = found ? await found.Exporter.FileTypes(found.Source, contextUser) : [];
        const fileType = fileTypes.find((type) => type.Key === fileTypeKey);
        if (!found || !fileType) {
            return null;
        }
        return await found.Exporter.BuildFile(found.Source, fileType, contextUser);
    } catch (error) {
        LogError(`Could not make the ${fileTypeKey} file of artifact ${artifactId}`, undefined, error);
        return null;
    }
}

/**
 * Loads the artifact and creates the exporter registered for its viewer. Returns `null` when the user
 * may not read the artifact, by the same check the MJ API applies, or when its viewer has no exporter.
 */
async function findArtifactExport(artifactId: string, contextUser: UserInfo): Promise<ArtifactExport | null> {
    const provider = contextUser.OwningProvider ?? Metadata.Provider;
    if (!await ArtifactPermissionEngine.Instance.CheckPermission(provider, artifactId, contextUser, 'Read')) {
        return null;
    }
    const latest = await LoadLatestArtifact(artifactId, contextUser);
    if (!latest) {
        return null;
    }
    const driverClass = await ResolveViewerDriverClass(latest.Artifact.TypeID, contextUser);
    const type = ArtifactMetadataEngine.Instance.FindArtifactTypeByID(latest.Artifact.TypeID);
    if (!driverClass || !type) {
        return null;
    }
    // Many viewers have no exporter, so look for a registration first: a miss is not an error here.
    const factory = MJGlobal.Instance.ClassFactory;
    if (!factory.GetRegistration(BaseArtifactFileExporter, driverClass)) {
        return null;
    }
    const exporter = factory.CreateInstance<BaseArtifactFileExporter>(BaseArtifactFileExporter, driverClass);
    return exporter ? { Exporter: exporter, Source: { Latest: latest, Type: type } } : null;
}
