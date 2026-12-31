/**
 * @module @memberjunction/messaging-adapters
 * @description Makes Word, Markdown and PDF files of a Markdown document artifact, as MJ Explorer's
 * Export menu does, and the HTML file of a document that is a whole HTML page.
 */

import { Metadata, type UserInfo } from '@memberjunction/core';
import { CleanMarkdownForExport, ConvertMarkdownToDocxBytes, ConvertMarkdownToPrintableHtml } from '@memberjunction/export-engine';
import { RegisterClass } from '@memberjunction/global';
import {
    ArtifactFile, ArtifactFileBaseName, ArtifactFileSource, ArtifactFileType, ArtifactText, ArtifactTitle, BaseArtifactFileExporter,
} from './artifact-file-exporter.js';
import { HeadlessPdfPrinter } from './headless-pdf-printer.js';
import { IsHtmlPage, RemoveEscapedHtmlCharacters } from './html-page.js';

/** The driver class of MJ Explorer's viewer for Markdown documents. */
const MARKDOWN_VIEWER_DRIVER_CLASS = 'MarkdownArtifactViewerPlugin';

const WORD_FILE_TYPE: ArtifactFileType = { Key: 'docx', Name: 'Word' };
const MARKDOWN_FILE_TYPE: ArtifactFileType = { Key: 'md', Name: 'Markdown' };
const PDF_FILE_TYPE: ArtifactFileType = { Key: 'pdf', Name: 'PDF' };

/** The file type of a document that is a whole HTML page, as MJ Explorer offers for HTML. */
const HTML_FILE_TYPE: ArtifactFileType = { Key: 'html', Name: 'HTML' };

/** Text under a live data block in the Word and PDF files. The server does not run the block's query. */
const LIVE_BLOCK_NOTE = 'Open the document in MJ Explorer to see live data.';

/**
 * Makes the Word, Markdown and PDF files of a document. Record links become their labels, and the
 * block ID and lock lines of the MJ editor are left out. In the Word and PDF files, a frozen data
 * block shows its saved rows and a live data block shows {@link LIVE_BLOCK_NOTE}. The PDF has A4
 * portrait pages, the first PDF choice of MJ Explorer's Export menu. A document that is a whole HTML
 * page has only an HTML file, because its Word and Markdown files would hold the page source.
 */
@RegisterClass(BaseArtifactFileExporter, MARKDOWN_VIEWER_DRIVER_CLASS)
export class MarkdownArtifactFileExporter extends BaseArtifactFileExporter {
    public async FileTypes(source: ArtifactFileSource): Promise<ArtifactFileType[]> {
        const markdown = ArtifactText(source);
        if (!markdown) {
            return [];
        }
        return IsHtmlPage(markdown) ? [HTML_FILE_TYPE] : [WORD_FILE_TYPE, MARKDOWN_FILE_TYPE, PDF_FILE_TYPE];
    }

    public async BuildFile(source: ArtifactFileSource, fileType: ArtifactFileType, contextUser: UserInfo): Promise<ArtifactFile | null> {
        const markdown = ArtifactText(source);
        if (!markdown) {
            return null;
        }
        const title = ArtifactTitle(source.Latest);
        const baseName = ArtifactFileBaseName(title);
        const provider = contextUser.OwningProvider ?? Metadata.Provider;
        if (fileType.Key === HTML_FILE_TYPE.Key) {
            return IsHtmlPage(markdown) ? buildHtmlFile(baseName, markdown) : null;
        }
        if (fileType.Key === WORD_FILE_TYPE.Key) {
            const data = await ConvertMarkdownToDocxBytes(markdown, title || 'Document', {
                LiveBlockNote: LIVE_BLOCK_NOTE,
                ContextUser: contextUser,
                Provider: provider,
                HostArtifactID: source.Latest.Artifact.ID,
            });
            return { FileName: `${baseName}.docx`, Data: data, Description: 'The document in Word format.' };
        }
        if (fileType.Key === MARKDOWN_FILE_TYPE.Key) {
            const data = new TextEncoder().encode(CleanMarkdownForExport(markdown, {
                ContextUser: contextUser,
                Provider: provider,
                HostArtifactID: source.Latest.Artifact.ID,
            }));
            return { FileName: `${baseName}.md`, Data: data, Description: 'The document in Markdown format.' };
        }
        if (fileType.Key === PDF_FILE_TYPE.Key) {
            const html = await ConvertMarkdownToPrintableHtml(markdown, title || 'Document', {
                LiveBlockNote: LIVE_BLOCK_NOTE,
                Orientation: 'portrait',
                ContextUser: contextUser,
                Provider: provider,
                HostArtifactID: source.Latest.Artifact.ID,
            });
            const data = await HeadlessPdfPrinter.Instance.PrintHtml(html);
            return data ? { FileName: `${baseName}.pdf`, Data: data, Description: 'The document as a PDF.' } : null;
        }
        return null;
    }
}

/** The HTML file of a document that is a whole HTML page, without the escaped characters. */
function buildHtmlFile(baseName: string, html: string): ArtifactFile {
    const data = new TextEncoder().encode(RemoveEscapedHtmlCharacters(html));
    return { FileName: `${baseName}.html`, Data: data, Description: 'The page in HTML format.' };
}
