/**
 * @module @memberjunction/messaging-adapters
 * @description Previews of text artifacts: Markdown documents, code, JSON and agent content, and
 * plain text.
 */

import { RunView, UserInfo } from '@memberjunction/core';
import { DocumentBlockSpec, DocumentLiveBlockEngine, MJArtifactVersionAttributeEntity } from '@memberjunction/core-entities';
import { CleanMarkdownForExport } from '@memberjunction/export-engine';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import { ArtifactFileSource, ArtifactText } from './artifact-file-exporter.js';
import { BaseArtifactPreviewer, BuildHtmlPicturePreview, ContentTypePreviewerKey, PreviewTitle } from './artifact-previewer.js';
import { IsHtmlPage, RemoveEscapedHtmlCharacters } from './html-page.js';
import { BuildCodePreview, BuildTextStartPreview } from './preview-text.js';
import { PicturePreview, TextPreview } from './types.js';

/** The version attribute that holds an agent's HTML report of JSON content, as MJ Explorer reads it. */
const DISPLAY_HTML_ATTRIBUTE = 'displayhtml';

/** The version attribute that holds an agent's Markdown summary of JSON content, as MJ Explorer reads it. */
const DISPLAY_MARKDOWN_ATTRIBUTE = 'displaymarkdown';

/** The agent's display versions of JSON content, from the version attributes. */
interface DisplayAttributes {
    Html: string | null;
    Markdown: string | null;
}

/**
 * Previews a Markdown document: its start, with a note in place of each live data block. A
 * document that is a whole HTML page is shown as a picture, because a chat card cannot show HTML.
 */
@RegisterClass(BaseArtifactPreviewer, 'MarkdownArtifactViewerPlugin')
export class MarkdownArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource): Promise<TextPreview | PicturePreview | null> {
        const markdown = ArtifactText(source);
        if (!markdown) {
            return null;
        }
        if (IsHtmlPage(markdown)) {
            return BuildHtmlPicturePreview(PreviewTitle(source), RemoveEscapedHtmlCharacters(markdown));
        }
        return BuildMarkdownPreview(PreviewTitle(source), markdown, 'The start of the document.');
    }
}

/** Previews code: its first lines, in the language of the artifact type. */
@RegisterClass(BaseArtifactPreviewer, 'CodeArtifactViewerPlugin')
export class CodeArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource): Promise<TextPreview | null> {
        const code = ArtifactText(source);
        return code ? BuildCodePreview(PreviewTitle(source), code, source.Type.Name) : null;
    }
}

/**
 * Previews JSON in the order MJ Explorer shows it: the agent's HTML report as a picture, else the
 * agent's Markdown summary, else the first lines of the formatted JSON.
 */
@RegisterClass(BaseArtifactPreviewer, 'JsonArtifactViewerPlugin')
export class JsonArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource, contextUser: UserInfo): Promise<TextPreview | PicturePreview | null> {
        const title = PreviewTitle(source);
        const display = await loadDisplayAttributes(source.Latest.Version.ID, contextUser);
        if (display.Html) {
            return BuildHtmlPicturePreview(title, display.Html);
        }
        if (display.Markdown) {
            return BuildMarkdownPreview(title, display.Markdown, 'The start of the summary.');
        }
        const json = ArtifactText(source);
        return json ? BuildCodePreview(title, formatJson(json), 'JSON') : null;
    }
}

/** Previews ML experiment results as JSON content. */
@RegisterClass(BaseArtifactPreviewer, 'MLExperimentResultsViewerPlugin')
export class MLExperimentResultsArtifactPreviewer extends JsonArtifactPreviewer {}

/** Previews a video production plan as JSON content. */
@RegisterClass(BaseArtifactPreviewer, 'VideoProductionViewerPlugin')
export class VideoProductionArtifactPreviewer extends JsonArtifactPreviewer {}

/** Previews a text artifact with no viewer: the start of the text, shown as written. */
@RegisterClass(BaseArtifactPreviewer, ContentTypePreviewerKey('text/*'))
export class PlainTextArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource): Promise<TextPreview | null> {
        const text = ArtifactText(source);
        return text ? BuildTextStartPreview(PreviewTitle(source), text, 'plain', 'The start of the text.') : null;
    }
}

/**
 * The preview of a Markdown text. Lines with only an HTML comment are left out, record links become
 * their labels, and each live data block becomes a note that names it.
 */
export function BuildMarkdownPreview(title: string, markdown: string, cutNote: string): TextPreview | null {
    const parts = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(markdown).map((segment) =>
        segment.Type === 'mj-block' && segment.BlockSpec ? describeBlock(segment.BlockSpec) : CleanMarkdownForExport(segment.RawText).trim(),
    );
    const text = parts.filter((part) => part.length > 0).join('\n\n').replace(/\n{3,}/g, '\n\n');
    return BuildTextStartPreview(title, text, 'markdown', cutNote);
}

/** A Markdown note in place of a live data block, which the chat cannot show. */
function describeBlock(block: DocumentBlockSpec): string {
    const name = block.Title?.trim() || block.Kind;
    const what = block.Mode === 'Live' ? 'this live data' : 'this part';
    return `_${name}: open the document in MJ Explorer to see ${what}._`;
}

/** The JSON with two-space indents, or the text as it is when it is not valid JSON. */
function formatJson(json: string): string {
    try {
        return JSON.stringify(JSON.parse(json), null, 2);
    } catch {
        return json;
    }
}

/** The version's `displayHtml` and `displayMarkdown` attributes, read with the user's permissions. */
async function loadDisplayAttributes(versionId: string, contextUser: UserInfo): Promise<DisplayAttributes> {
    const result = await new RunView().RunView<Pick<MJArtifactVersionAttributeEntity, 'Name' | 'Value'>>({
        EntityName: 'MJ: Artifact Version Attributes',
        ExtraFilter: `ArtifactVersionID='${EscapeSQLString(versionId)}'`,
        Fields: ['Name', 'Value'],
        ResultType: 'simple',
    }, contextUser);
    const rows = result?.Success ? result.Results : [];
    const valueOf = (name: string): string | null => {
        const row = rows.find((attribute) => attribute.Name?.trim().toLowerCase() === name);
        return row ? attributeText(row.Value) : null;
    };
    return { Html: valueOf(DISPLAY_HTML_ATTRIBUTE), Markdown: valueOf(DISPLAY_MARKDOWN_ATTRIBUTE) };
}

/** An attribute value as text: a JSON string is decoded, and an empty value or "null" gives `null`. */
function attributeText(value: string | null): string | null {
    const raw = value?.trim();
    if (!raw || raw === 'null') {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === 'string' && parsed.trim() && parsed !== 'null' ? parsed : null;
    } catch {
        return raw;
    }
}
