import { PrepareDocumentExport } from '../export/document-export.util.js';
import { SerializeDocumentBlock } from '../docs/document-blocks.js';
import type { DocxWriteOptions } from './office-round-trip-types.js';
import { DecodeUtf8, StripXmlTagsLinear } from './office-zip-util.js';

/** The adapter is also a public entry point. Enforce projection before writing even without an MJ host. */
export function ProjectOfficeDocument(markdown: string, options: DocxWriteOptions = {}) {
    const prepared = PrepareDocumentExport(markdown, {
        Strict: options.Strict, AllowSampledData: options.AllowSampledData, LiveBlockResults: options.LiveBlockResults,
        VerifyFrozenSnapshot: options.VerifyFrozenSnapshot, ProjectFrozenSnapshot: options.ProjectFrozenSnapshot,
    });
    const project = (text: string) => text?.includes(':::mj-block') ? prepared.PrepareRelatedPart(text).MarkdownWithNotices : text;
    const markup = options.ExportMode === 'markup';
    const Suggestions = markup ? options.Suggestions?.map(item => ({
        ...item, DeletedText: project(item.DeletedText), InsertedText: project(item.InsertedText),
        OriginalText: item.OriginalText && project(item.OriginalText),
        ProposedText: item.ProposedText && project(item.ProposedText),
        Rationale: item.Rationale && project(item.Rationale),
    })) : [];
    const Comments = markup ? options.Comments?.map(item => ({
        ...item, BodyText: project(item.BodyText), QuotedText: item.QuotedText && project(item.QuotedText),
        Replies: item.Replies?.map(reply => ({ ...reply, BodyText: project(reply.BodyText) })),
    })) : [];
    const MJBlocks = options.MJBlocks?.map(block => {
        const metadata = prepared.PrepareRelatedPart(SerializeDocumentBlock(block));
        return metadata.Resolve(block).Block;
    });
    return { Markdown: prepared.MarkdownWithNotices, Options: { ...options, Suggestions, Comments, MJBlocks } };
}

/** Inspect all XML, including header/footer, comment extensions, hidden ODF parts and relationship targets. */
export function HasArchivedSnapshot(entries: ReadonlyMap<string, Uint8Array>): boolean {
    for (const [path, bytes] of entries) {
        if (!/\.(xml|rels)$/i.test(path)) continue;
        const xml = DecodeUtf8(bytes).replace(/\0/g, '')
            .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, code: string) =>
                String.fromCharCode(code.toLowerCase().startsWith('x') ? parseInt(code.slice(1), 16) : Number(code)));
        const directive = /FrozenSnapshot|:::mj-block/i;
        if (directive.test(xml) || directive.test(StripXmlTagsLinear(xml))) return true;
    }
    return false;
}
