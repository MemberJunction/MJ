/**
 * @module @memberjunction/messaging-adapters
 * @description The base class of the exporters that make files of an artifact. Each MJ Explorer
 * artifact viewer has at most one exporter, registered with
 * `@RegisterClass(BaseArtifactFileExporter, '<viewer driver class>')`.
 */

import type { UserInfo } from '@memberjunction/core';
import type { MJArtifactTypeEntity } from '@memberjunction/core-entities';
import { RequiresSubclass } from '@memberjunction/global';
import { FirstText, LatestArtifact } from './artifact-source.js';

/** A file type a user can get for an artifact, for example Word for a document. */
export interface ArtifactFileType {
    /** Identifies the file type among the types of one artifact. */
    Key: string;
    /** The name a user knows the file type by, for example "Word". */
    Name: string;
}

/** A file made from an artifact. */
export interface ArtifactFile {
    /** The file name, with its extension. */
    FileName: string;
    Data: Uint8Array;
    /** One or two sentences about what the file holds, shown on the upload card. */
    Description: string;
}

/** The artifact an exporter makes files from. */
export interface ArtifactFileSource {
    Latest: LatestArtifact;
    /** The artifact's own type, which can be a child of the type that names the viewer. */
    Type: MJArtifactTypeEntity;
}

/** File name when the artifact has no usable title. */
const DEFAULT_FILE_NAME = 'artifact';

/** Characters a file name keeps, so the name stays readable in the chat. */
const MAX_FILE_NAME_CHARS = 100;

/** Characters that OneDrive and Windows do not allow in a file name. */
const FILE_NAME_FORBIDDEN_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f]/g;

/**
 * Makes files of the artifacts that one MJ Explorer viewer shows, with the file types the viewer's
 * Export menu offers.
 */
@RequiresSubclass()
export abstract class BaseArtifactFileExporter {
    /**
     * The file types of the artifact, reading stored files with the user's permissions when the types
     * depend on the content. Empty when the artifact has nothing to export.
     */
    public abstract FileTypes(source: ArtifactFileSource, contextUser: UserInfo): Promise<ArtifactFileType[]>;

    /**
     * Makes the file of one of the artifact's file types, reading data with the user's permissions.
     *
     * @returns The file, or `null` when it cannot be made.
     */
    public abstract BuildFile(source: ArtifactFileSource, fileType: ArtifactFileType, contextUser: UserInfo): Promise<ArtifactFile | null>;
}

/** The title of the artifact's latest version, else of the artifact. */
export function ArtifactTitle(latest: LatestArtifact): string {
    return FirstText(latest.Version.Name, latest.Artifact.Name) ?? '';
}

/** The title as a file name without the extension: forbidden characters become hyphens. */
export function ArtifactFileBaseName(title: string): string {
    const name = title.replace(FILE_NAME_FORBIDDEN_CHARACTERS, '-').replace(/\s+/g, ' ').trim().slice(0, MAX_FILE_NAME_CHARS).trim();
    return name.replace(/^\.+|\.+$/g, '') || DEFAULT_FILE_NAME;
}

/** The text content of the artifact's latest version, or `null` when it has none. */
export function ArtifactText(source: ArtifactFileSource): string | null {
    const content = source.Latest.Version.Content;
    return content && content.trim() ? content : null;
}
