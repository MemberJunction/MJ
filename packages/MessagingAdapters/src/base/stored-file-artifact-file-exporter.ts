/**
 * @module @memberjunction/messaging-adapters
 * @description Offers the original file of a file artifact, for example a Word file or a PDF that an
 * agent made, as MJ Explorer's download button does for these viewers.
 */

import { GetAttachmentService } from '@memberjunction/aiengine';
import type { UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    ArtifactFile, ArtifactFileBaseName, ArtifactFileSource, ArtifactFileType, ArtifactTitle, BaseArtifactFileExporter,
} from './artifact-file-exporter.js';

/** The names users know some file types by. Other types use the extension in capitals, for example "PNG". */
const FILE_TYPE_NAMES: Readonly<Record<string, string>> = {
    docx: 'Word',
    xlsx: 'Excel',
    pptx: 'PowerPoint',
    pdf: 'PDF',
};

/** A file kept in the artifact version's text as a base64 data URL. */
const BASE64_DATA_URL = /^data:[^,]*;base64,(.*)$/s;

/**
 * Offers the file of a Word, PDF, Excel, image, audio or video artifact. The version keeps the file in its
 * text as a base64 data URL, or in MJ storage, which is read with the user's permissions.
 */
@RegisterClass(BaseArtifactFileExporter, 'DocxArtifactViewerPlugin')
@RegisterClass(BaseArtifactFileExporter, 'PdfArtifactViewerPlugin')
@RegisterClass(BaseArtifactFileExporter, 'XlsxArtifactViewerPlugin')
@RegisterClass(BaseArtifactFileExporter, 'ImageArtifactViewerPlugin')
@RegisterClass(BaseArtifactFileExporter, 'AudioArtifactViewerPlugin')
@RegisterClass(BaseArtifactFileExporter, 'VideoArtifactViewerPlugin')
export class StoredFileArtifactFileExporter extends BaseArtifactFileExporter {
    public async FileTypes(source: ArtifactFileSource): Promise<ArtifactFileType[]> {
        const extension = fileExtension(source);
        if (!extension || !hasStoredFile(source)) {
            return [];
        }
        return [{ Key: extension, Name: FILE_TYPE_NAMES[extension] ?? extension.toUpperCase() }];
    }

    public async BuildFile(source: ArtifactFileSource, fileType: ArtifactFileType, contextUser: UserInfo): Promise<ArtifactFile | null> {
        if (fileType.Key !== fileExtension(source)) {
            return null;
        }
        const data = await ReadStoredArtifactFile(source, contextUser);
        if (!data) {
            return null;
        }
        return { FileName: fileName(source, fileType.Key), Data: data, Description: `The original ${fileType.Name} file.` };
    }
}

/** The lower-case extension of the stored file's name, or `null` when the name has none. */
function fileExtension(source: ArtifactFileSource): string | null {
    const match = /\.([A-Za-z0-9]+)$/.exec(source.Latest.Version.FileName ?? '');
    return match ? match[1].toLowerCase() : null;
}

/** True when the version keeps a file in MJ storage or in its text. */
function hasStoredFile(source: ArtifactFileSource): boolean {
    const version = source.Latest.Version;
    return version.ContentMode === 'File' ? !!version.FileID : BASE64_DATA_URL.test(version.Content ?? '');
}

/**
 * The bytes of the file that the artifact version keeps in MJ storage or in its text as a base64
 * data URL. A file in MJ storage is read with the user's permissions.
 *
 * @returns The bytes, or `null` when the version has no file or the file cannot be read.
 */
export async function ReadStoredArtifactFile(source: ArtifactFileSource, contextUser: UserInfo): Promise<Uint8Array | null> {
    const version = source.Latest.Version;
    const base64 = version.ContentMode === 'File'
        ? version.FileID ? await GetAttachmentService().DownloadFileContent(version.FileID, contextUser) : null
        : BASE64_DATA_URL.exec(version.Content ?? '')?.[1] ?? null;
    return base64 ? new Uint8Array(Buffer.from(base64, 'base64')) : null;
}

/** The stored file's name, with forbidden characters replaced, or the artifact's title. */
function fileName(source: ArtifactFileSource, extension: string): string {
    const stored = source.Latest.Version.FileName ?? '';
    const baseName = stored.slice(0, stored.length - extension.length - 1) || ArtifactTitle(source.Latest);
    return `${ArtifactFileBaseName(baseName)}.${extension}`;
}
