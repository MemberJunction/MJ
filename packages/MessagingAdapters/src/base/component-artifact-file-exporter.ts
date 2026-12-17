/**
 * @module @memberjunction/messaging-adapters
 * @description Prints a PDF of a report artifact, as MJ Explorer's Export menu does.
 */

import type { UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    ArtifactFile, ArtifactFileBaseName, ArtifactFileSource, ArtifactFileType, ArtifactTitle, BaseArtifactFileExporter,
} from './artifact-file-exporter.js';
import { FirstText } from './artifact-source.js';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { HeadlessPdfPrinter } from './headless-pdf-printer.js';
import { IsRegistryReference } from './registry-components.js';
import { ParseComponentSpec, REPORT_VIEWER_DRIVER_CLASS } from './report-artifact.js';

const PDF_FILE_TYPE: ArtifactFileType = { Key: 'pdf', Name: 'PDF' };

/**
 * Prints the PDF of a report: the server runs the report component as the user, with the user's
 * data permissions, and prints it on A4 landscape pages. Reports are often wide, so landscape keeps
 * their tables and charts readable. A report with no code yet, such as one with only its
 * requirements and mockup, has no PDF.
 */
@RegisterClass(BaseArtifactFileExporter, REPORT_VIEWER_DRIVER_CLASS)
export class ComponentArtifactFileExporter extends BaseArtifactFileExporter {
    public async FileTypes(source: ArtifactFileSource): Promise<ArtifactFileType[]> {
        const spec = ParseComponentSpec(source.Latest.Version.Content);
        return spec && canRun(spec) ? [PDF_FILE_TYPE] : [];
    }

    public async BuildFile(source: ArtifactFileSource, fileType: ArtifactFileType, contextUser: UserInfo): Promise<ArtifactFile | null> {
        const spec = ParseComponentSpec(source.Latest.Version.Content);
        if (fileType.Key !== PDF_FILE_TYPE.Key || !spec || !canRun(spec)) {
            return null;
        }
        const data = await HeadlessPdfPrinter.Instance.PrintReport(spec, contextUser, 'landscape');
        if (!data) {
            return null;
        }
        const title = FirstText(spec.title, ArtifactTitle(source.Latest), spec.name) ?? '';
        return { FileName: `${ArtifactFileBaseName(title)}.pdf`, Data: data, Description: 'The report as a PDF.' };
    }
}

/** True when the report holds its code or points to a component registry that holds it. */
function canRun(spec: ComponentSpec): boolean {
    return !!spec.code?.trim() || IsRegistryReference(spec);
}
