/**
 * @module @memberjunction/messaging-adapters
 * @description Previews of HTML pages, images, and audio, video and binary files.
 */

import { UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { ArtifactFileSource, ArtifactText } from './artifact-file-exporter.js';
import { BaseArtifactPreviewer, BuildHtmlPicturePreview, BuildSummaryPreview, ContentTypePreviewerKey, FileSizeFact, PreviewTitle } from './artifact-previewer.js';
import { FirstText } from './artifact-source.js';
import { ReadStoredArtifactFile } from './stored-file-artifact-file-exporter.js';
import { PicturePreview, SummaryPreview } from './types.js';

/** An image as base64, with its MIME type. */
interface PreviewImage {
    MimeType: string;
    Data: string;
}

/** A `data:` URL: its MIME type, whether it is base64, and its data. */
const DATA_URL = /^data:([^;,]+)((?:;[^;,]+)*?)(;base64)?,([\s\S]*)$/i;

/** The image MIME types of common image file extensions, for a stored image with no MIME type. */
const IMAGE_MIME_TYPES_BY_EXTENSION: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
};

/** Previews an HTML page as a picture of its first screen. */
@RegisterClass(BaseArtifactPreviewer, 'HtmlArtifactViewerPlugin')
export class HtmlArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource): Promise<PicturePreview | null> {
        const html = ArtifactText(source);
        return html ? BuildHtmlPicturePreview(PreviewTitle(source), html) : null;
    }
}

/**
 * Previews an image as its picture. An image that is only a link, or a file that cannot be read,
 * is described by its type, file name and size.
 */
@RegisterClass(BaseArtifactPreviewer, 'ImageArtifactViewerPlugin')
export class ImageArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource, contextUser: UserInfo): Promise<PicturePreview | SummaryPreview | null> {
        const image = await this.ReadImage(source, contextUser);
        if (!image) {
            return BuildFileFactsPreview(source);
        }
        const facts = [describeImageType(image.MimeType), FileSizeFact(source)].filter((fact): fact is string => !!fact);
        return { Kind: 'picture', Title: PreviewTitle(source), Facts: facts, Picture: { Format: 'image', MimeType: image.MimeType, Data: image.Data } };
    }

    /** The image of the latest version: a `data:` URL in the content, or a file in MJ storage read as the user. */
    protected async ReadImage(source: ArtifactFileSource, contextUser: UserInfo): Promise<PreviewImage | null> {
        const version = source.Latest.Version;
        const fromContent = readDataUrl(version.Content);
        if (fromContent) {
            return { MimeType: FirstText(version.MimeType) ?? fromContent.MimeType, Data: fromContent.Data };
        }
        const mimeType = FirstText(version.MimeType) ?? mimeTypeOfFile(version.FileName);
        if (version.ContentMode !== 'File' || !mimeType?.startsWith('image/')) {
            return null;
        }
        const bytes = await ReadStoredArtifactFile(source, contextUser);
        return bytes ? { MimeType: mimeType, Data: Buffer.from(bytes).toString('base64') } : null;
    }
}

/** Previews an SVG image as a picture. The SVG can be the content's text, a `data:` URL or a stored file. */
@RegisterClass(BaseArtifactPreviewer, 'SvgArtifactViewerPlugin')
export class SvgArtifactPreviewer extends ImageArtifactPreviewer {
    protected override async ReadImage(source: ArtifactFileSource, contextUser: UserInfo): Promise<PreviewImage | null> {
        const svg = ArtifactText(source)?.trim();
        if (svg?.startsWith('<')) {
            return { MimeType: 'image/svg+xml', Data: Buffer.from(svg, 'utf8').toString('base64') };
        }
        const image = await super.ReadImage(source, contextUser);
        return image ? { MimeType: 'image/svg+xml', Data: image.Data } : null;
    }
}

/** Previews an audio file by its type, file name and size. */
@RegisterClass(BaseArtifactPreviewer, 'AudioArtifactViewerPlugin')
export class AudioArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource): Promise<SummaryPreview> {
        return BuildFileFactsPreview(source);
    }
}

/** Previews a video file by its type, file name and size. */
@RegisterClass(BaseArtifactPreviewer, 'VideoArtifactViewerPlugin')
export class VideoArtifactPreviewer extends AudioArtifactPreviewer {}

/** Previews a binary file with no viewer by its type, file name and size. */
@RegisterClass(BaseArtifactPreviewer, ContentTypePreviewerKey('application/octet-stream'))
export class BinaryArtifactPreviewer extends AudioArtifactPreviewer {}

/** A summary preview with the artifact type's name, the stored file name and the size. */
export function BuildFileFactsPreview(source: ArtifactFileSource): SummaryPreview {
    const version = source.Latest.Version;
    return BuildSummaryPreview(PreviewTitle(source), [source.Type.Name, FirstText(version.FileName), FileSizeFact(source)]);
}

/** "PNG image", "SVG image". */
function describeImageType(mimeType: string): string {
    const subtype = mimeType.split('/')[1]?.split('+')[0]?.trim().toUpperCase();
    return subtype ? `${subtype} image` : 'Image';
}

/** The MIME type and base64 data of a `data:` URL, or `null` when the text is not one. */
function readDataUrl(content: string | null): PreviewImage | null {
    const match = DATA_URL.exec(content?.trim() ?? '');
    if (!match) {
        return null;
    }
    const [, mimeType, , base64, data] = match;
    return { MimeType: mimeType.toLowerCase(), Data: base64 ? data.trim() : Buffer.from(decodeURIComponent(data), 'utf8').toString('base64') };
}

/** The image MIME type for the file name's extension, or `null` when the extension is not a known image type. */
function mimeTypeOfFile(fileName: string | null): string | null {
    const extension = fileName?.split('.').pop()?.toLowerCase() ?? '';
    return IMAGE_MIME_TYPES_BY_EXTENSION[extension] ?? null;
}
