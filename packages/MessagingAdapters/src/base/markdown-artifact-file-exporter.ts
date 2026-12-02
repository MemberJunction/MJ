/**
 * @module @memberjunction/messaging-adapters
 * @description Makes Word and Markdown files of a Markdown document artifact, as MJ Explorer's
 * Export menu does.
 */

import type { UserInfo } from '@memberjunction/core';
import { CleanMarkdownForExport, ConvertMarkdownToDocxBytes } from '@memberjunction/export-engine';
import { RegisterClass } from '@memberjunction/global';
import {
    ArtifactFile, ArtifactFileBaseName, ArtifactFileSource, ArtifactFileType, ArtifactText, ArtifactTitle, BaseArtifactFileExporter,
} from './artifact-file-exporter.js';

/** The driver class of MJ Explorer's viewer for Markdown documents. */
const MARKDOWN_VIEWER_DRIVER_CLASS = 'MarkdownArtifactViewerPlugin';

const WORD_FILE_TYPE: ArtifactFileType = { Key: 'docx', Name: 'Word' };
const MARKDOWN_FILE_TYPE: ArtifactFileType = { Key: 'md', Name: 'Markdown' };

/** Text under a live data block in the Word file. The server does not run the block's query. */
const LIVE_BLOCK_NOTE = 'Open the document in MJ Explorer to see live data.';

/**
 * Makes the Word and Markdown files of a document. Record links become their labels, and the block
 * ID and lock lines of the MJ editor are left out. In the Word
 * file, a frozen data block shows its saved rows and a live data block shows {@link LIVE_BLOCK_NOTE}.
 */
@RegisterClass(BaseArtifactFileExporter, MARKDOWN_VIEWER_DRIVER_CLASS)
export class MarkdownArtifactFileExporter extends BaseArtifactFileExporter {
    public FileTypes(source: ArtifactFileSource): ArtifactFileType[] {
        return ArtifactText(source) ? [WORD_FILE_TYPE, MARKDOWN_FILE_TYPE] : [];
    }

    public async BuildFile(source: ArtifactFileSource, fileType: ArtifactFileType, _contextUser: UserInfo): Promise<ArtifactFile | null> {
        const markdown = ArtifactText(source);
        if (!markdown) {
            return null;
        }
        const title = ArtifactTitle(source.Latest);
        const baseName = ArtifactFileBaseName(title);
        if (fileType.Key === WORD_FILE_TYPE.Key) {
            const data = await ConvertMarkdownToDocxBytes(markdown, title || 'Document', { LiveBlockNote: LIVE_BLOCK_NOTE });
            return { FileName: `${baseName}.docx`, Data: data, Description: 'The document in Word format.' };
        }
        if (fileType.Key === MARKDOWN_FILE_TYPE.Key) {
            const data = new TextEncoder().encode(CleanMarkdownForExport(markdown));
            return { FileName: `${baseName}.md`, Data: data, Description: 'The document in Markdown format.' };
        }
        return null;
    }
}
