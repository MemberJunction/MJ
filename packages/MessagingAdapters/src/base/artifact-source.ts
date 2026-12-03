/**
 * @module @memberjunction/messaging-adapters
 * @description Reads an artifact and its latest version, and finds the MJ Explorer viewer for its type.
 */

import { RunView, UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine, MJArtifactEntity, MJArtifactTypeEntity, MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet } from '@memberjunction/global';

/** The artifact fields a chat reply uses. */
export type ArtifactRow = Pick<MJArtifactEntity, 'ID' | 'Name' | 'Description' | 'TypeID'>;

/** The artifact version fields a chat reply uses. */
export type ArtifactVersionRow = Pick<MJArtifactVersionEntity,
    'ID' | 'VersionNumber' | 'Name' | 'Description' | 'Content' | 'Configuration' | 'ContentMode' | 'FileID' | 'FileName' | 'MimeType' | 'ContentSizeBytes'>;

/** An artifact and its latest version. */
export interface LatestArtifact {
    Artifact: ArtifactRow;
    Version: ArtifactVersionRow;
}

/**
 * Reads the artifact and its latest version in one round trip, with the user's permissions.
 *
 * @returns The artifact and version, or `null` when either cannot be read.
 */
export async function LoadLatestArtifact(artifactId: string, contextUser: UserInfo): Promise<LatestArtifact | null> {
    const id = EscapeSQLString(artifactId);
    const [artifactResult, versionResult] = await new RunView().RunViews<ArtifactRow | ArtifactVersionRow>([
        {
            EntityName: 'MJ: Artifacts',
            ExtraFilter: `ID='${id}'`,
            Fields: ['ID', 'Name', 'Description', 'TypeID'],
            ResultType: 'simple',
            MaxRows: 1,
        },
        {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${id}'`,
            OrderBy: 'VersionNumber DESC',
            Fields: ['ID', 'VersionNumber', 'Name', 'Description', 'Content', 'Configuration', 'ContentMode', 'FileID', 'FileName', 'MimeType', 'ContentSizeBytes'],
            ResultType: 'simple',
            MaxRows: 1,
        },
    ], contextUser);
    const artifact = artifactResult?.Success ? artifactResult.Results[0] as ArtifactRow | undefined : undefined;
    const version = versionResult?.Success ? versionResult.Results[0] as ArtifactVersionRow | undefined : undefined;
    return artifact && version ? { Artifact: artifact, Version: version } : null;
}

/**
 * The viewer class MJ Explorer uses for an artifact type: the type's own `DriverClass`, or the
 * nearest parent type's.
 *
 * @returns The viewer class, or `null` when no type in the chain has one.
 */
export async function ResolveViewerDriverClass(typeId: string, contextUser: UserInfo): Promise<string | null> {
    const engine = ArtifactMetadataEngine.Instance;
    await engine.Config(false, contextUser);
    let type: MJArtifactTypeEntity | undefined = engine.FindArtifactTypeByID(typeId);
    const visited = new UUIDSet();
    while (type && !type.DriverClass && type.ParentID && !visited.Has(type.ID)) {
        visited.Add(type.ID);
        type = engine.FindArtifactTypeByID(type.ParentID);
    }
    return type?.DriverClass ?? null;
}

/** The first value that is a string with text, trimmed, or `null` when there is none. */
export function FirstText(...values: unknown[]): string | null {
    for (const value of values) {
        const trimmed = typeof value === 'string' ? value.trim() : '';
        if (trimmed) {
            return trimmed;
        }
    }
    return null;
}
