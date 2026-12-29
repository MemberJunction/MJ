/**
 * @module @memberjunction/messaging-adapters
 * @description Makes PowerPoint and PDF files of a presentation artifact, as MJ Explorer's Export
 * menu does.
 */

import { Metadata, type UserInfo } from '@memberjunction/core';
import { DocumentBlockExecutionResult, SlideDeckEngine, SlideDeckSpec } from '@memberjunction/core-entities';
import { BuildPrintableSlideDeckHtml, BuildSlideDeckPptxAsync, SlideDeckExportUser } from '@memberjunction/export-engine';
import { RegisterClass } from '@memberjunction/global';
import {
    ArtifactFile, ArtifactFileBaseName, ArtifactFileSource, ArtifactFileType, ArtifactText, ArtifactTitle, BaseArtifactFileExporter,
} from './artifact-file-exporter.js';
import { HeadlessPdfPrinter } from './headless-pdf-printer.js';

/** The driver class of MJ Explorer's viewer for presentations. */
const SLIDE_DECK_VIEWER_DRIVER_CLASS = 'SlideDeckArtifactViewerPlugin';

const POWERPOINT_FILE_TYPE: ArtifactFileType = { Key: 'pptx', Name: 'PowerPoint' };
const PDF_FILE_TYPE: ArtifactFileType = { Key: 'pdf', Name: 'PDF' };

/** Text under the title of a live data block. The server does not run the block's query. */
const LIVE_BLOCK_NOTE = 'Open the presentation in MJ Explorer to see live data.';

/**
 * Makes the PowerPoint file and the PDF of a presentation. A frozen data block shows its saved
 * rows, and a live data block shows its title and {@link LIVE_BLOCK_NOTE}. The PDF has one page for
 * each slide, with its speaker notes, as MJ Explorer prints it.
 */
@RegisterClass(BaseArtifactFileExporter, SLIDE_DECK_VIEWER_DRIVER_CLASS)
export class SlideDeckArtifactFileExporter extends BaseArtifactFileExporter {
    public async FileTypes(source: ArtifactFileSource): Promise<ArtifactFileType[]> {
        return ArtifactText(source) ? [POWERPOINT_FILE_TYPE, PDF_FILE_TYPE] : [];
    }

    public async BuildFile(source: ArtifactFileSource, fileType: ArtifactFileType, contextUser: UserInfo): Promise<ArtifactFile | null> {
        const content = ArtifactText(source);
        if (!content) {
            return null;
        }
        const title = ArtifactTitle(source.Latest);
        const deck = SlideDeckEngine.Instance.ParseDeckSpec(content, title || 'Presentation', source.Latest.Artifact.ID);
        const baseName = ArtifactFileBaseName(title || deck.Title);
        const exportedBy: SlideDeckExportUser = { ID: contextUser.ID, Name: contextUser.Name };
        if (fileType.Key === POWERPOINT_FILE_TYPE.Key) {
            const pptx = await BuildSlideDeckPptxAsync(deck, noBlockResults(), {
                ApproveAssetUrl: approvedAssetOrigin,
                LiveBlockNote: LIVE_BLOCK_NOTE,
                ExportedBy: exportedBy,
                ContextUser: contextUser,
                Provider: contextUser.OwningProvider ?? Metadata.Provider,
                HostArtifactID: source.Latest.Artifact.ID,
            });
            return { FileName: `${baseName}.pptx`, Data: pptx.Bytes, Description: ['The presentation in PowerPoint format.', ...pptx.Warnings].join(' ') };
        }
        if (fileType.Key === PDF_FILE_TYPE.Key) {
            const data = await printDeck(deck, exportedBy, contextUser, source.Latest.Artifact.ID);
            return data ? { FileName: `${baseName}.pdf`, Data: data, Description: 'The presentation as a PDF.' } : null;
        }
        return null;
    }
}

/** Deployment-owned HTTPS origins only. A deck cannot grant itself outbound access. */
function approvedAssetOrigin(value: string): boolean {
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password) return false;
        return (process.env.MJ_SLIDES_ASSET_ORIGINS ?? '').split(',').some(origin => origin.trim() === url.origin);
    } catch {
        return false;
    }
}

/** No block has run: the server shows saved rows of frozen blocks only. */
function noBlockResults(): ReadonlyMap<string, DocumentBlockExecutionResult> {
    return new Map<string, DocumentBlockExecutionResult>();
}

function printDeck(deck: SlideDeckSpec, exportedBy: SlideDeckExportUser, contextUser: UserInfo, hostArtifactID: string): Promise<Uint8Array | null> {
    const html = BuildPrintableSlideDeckHtml(deck, noBlockResults(), {
        LiveBlockNote: LIVE_BLOCK_NOTE,
        ExportedBy: exportedBy,
        IncludeSpeakerNotes: true,
        ContextUser: contextUser,
        Provider: contextUser.OwningProvider ?? Metadata.Provider,
        HostArtifactID: hostArtifactID,
    });
    return HeadlessPdfPrinter.Instance.PrintHtml(html);
}
