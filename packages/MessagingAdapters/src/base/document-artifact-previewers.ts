/**
 * @module @memberjunction/messaging-adapters
 * @description Previews of document artifacts: presentations, Word files, PDF files and whiteboards.
 */

import { UserInfo } from '@memberjunction/core';
import { SlideDeckEngine } from '@memberjunction/core-entities';
import { ParsePdf, ParseWord } from '@memberjunction/document-parsing';
import { RegisterClass } from '@memberjunction/global';
import { ArtifactFileSource, ArtifactText } from './artifact-file-exporter.js';
import { BaseArtifactPreviewer, BuildSummaryPreview, DescribeCount, FileSizeFact, PreviewTitle } from './artifact-previewer.js';
import { FirstText } from './artifact-source.js';
import { BuildTextStartPreview } from './preview-text.js';
import { ReadStoredArtifactFile } from './stored-file-artifact-file-exporter.js';
import { SummaryPreview, TextPreview } from './types.js';

/** A parsed JSON object. Whiteboard content is read field by field, because its shape has changed over time. */
type JsonObject = Record<string, unknown>;

/** Previews a presentation: its slide count and slide titles. */
@RegisterClass(BaseArtifactPreviewer, 'SlideDeckArtifactViewerPlugin')
export class SlideDeckArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource): Promise<SummaryPreview | null> {
        const content = ArtifactText(source);
        if (!content) {
            return null;
        }
        const title = PreviewTitle(source);
        const deck = SlideDeckEngine.Instance.ParseDeckSpec(content, title, source.Latest.Artifact.ID);
        const slideTitles = deck.Slides.map((slide) => FirstText(slide.Title) ?? `Slide ${slide.SlideNumber}`);
        return BuildSummaryPreview(title, [DescribeCount(deck.Slides.length, 'slide')], slideTitles, 'slide');
    }
}

/** Previews a Word file: the start of its text. */
@RegisterClass(BaseArtifactPreviewer, 'DocxArtifactViewerPlugin')
export class DocxArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource, contextUser: UserInfo): Promise<TextPreview | null> {
        const bytes = await ReadStoredArtifactFile(source, contextUser);
        if (!bytes) {
            return null;
        }
        const document = await ParseWord(bytes);
        return BuildTextStartPreview(PreviewTitle(source), document.Text, 'plain', 'The start of the document.');
    }
}

/** Previews a PDF file: its page count and size. */
@RegisterClass(BaseArtifactPreviewer, 'PdfArtifactViewerPlugin')
export class PdfArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource, contextUser: UserInfo): Promise<SummaryPreview | null> {
        const bytes = await ReadStoredArtifactFile(source, contextUser);
        const pages = bytes ? (await ParsePdf(bytes)).Pages : undefined;
        const facts = [typeof pages === 'number' ? DescribeCount(pages, 'page') : null, FileSizeFact(source)];
        return facts.some(Boolean) ? BuildSummaryPreview(PreviewTitle(source), facts) : null;
    }
}

/** Previews a whiteboard: its item and page counts and the labels of its items. */
@RegisterClass(BaseArtifactPreviewer, 'WhiteboardArtifactViewerPlugin')
export class WhiteboardArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource): Promise<SummaryPreview | null> {
        const board = parseJsonObject(ArtifactText(source));
        if (!board) {
            return null;
        }
        const pages = Array.isArray(board.pages) ? board.pages.filter(isJsonObject) : [];
        const items = pages.length > 0 ? pages.flatMap((page) => jsonObjects(page.items)) : jsonObjects(board.items ?? board.elements);
        const facts = [DescribeCount(items.length, 'item'), pages.length > 1 ? DescribeCount(pages.length, 'page') : null];
        const labels = items.map(itemLabel).filter((label): label is string => !!label);
        return BuildSummaryPreview(PreviewTitle(source), facts, labels, 'label');
    }
}

/** The first line of a whiteboard item's text, label or title, or `null` when it has none. */
function itemLabel(item: JsonObject): string | null {
    const text = FirstText(item.Text, item.text, item.Label, item.label, item.Title, item.title);
    return text ? text.split('\n')[0].trim() || null : null;
}

function parseJsonObject(text: string | null): JsonObject | null {
    if (!text) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(text);
        return isJsonObject(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function jsonObjects(value: unknown): JsonObject[] {
    return Array.isArray(value) ? value.filter(isJsonObject) : [];
}

function isJsonObject(value: unknown): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
