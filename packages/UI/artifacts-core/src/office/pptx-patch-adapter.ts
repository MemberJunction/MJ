import { ReadPptxRunStyle } from '../slides/slide-deck-pptx-engine.js';
import { GetDefaultSlideDeckEngine, type FrozenBlockExportVerificationOptions, type SlideDeckSpec } from '../slides/slide-deck-engine.js';
import {
    ReadPptxMetadata, ReplacePptxMetadata, type CustomPptxMeta, type CustomPptxMetaSlide
} from '../slides/slide-pptx-metadata.js';
import { PptxPatchLinks } from './pptx-patch-links.js';
import type {
    OfficeAnchoredCommentItem,
    OfficeExportMode,
    OfficeFidelityReport,
    OfficeFidelityWarning,
} from './office-round-trip-types.js';
import {
    BuildSafeZipArchive,
    DecodeOfficeXml,
    DecodeUtf8,
    EncodeUtf8,
    EnsureContentTypeOverride,
    EnsureOfficeRelationship,
    EscapeOfficeXml,
    ExtractSafeZipArchive,
    ParseOfficeRelationshipsXml,
    ReadOfficeXmlAttr,
    ResolveOfficeRelTarget,
} from './office-zip-util.js';

const REL_TYPE_COMMENT_AUTHORS =
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors';
const REL_TYPE_COMMENTS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const REL_TYPE_NOTES_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide';
const REL_TYPE_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const CT_COMMENT_AUTHORS = 'application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml';
const CT_COMMENTS = 'application/vnd.openxmlformats-officedocument.presentationml.comments+xml';

const customPath = 'docProps/custom.xml';
type Archive = Map<string, Uint8Array>;

function pageKey(page: CustomPptxMetaSlide): string {
    return JSON.stringify([page.SourceSlideID, page.ContinuationIndex, page.ContinuationCount]);
}

/** Options controlling {@link PptxPatchAdapter.PatchPptxBytes}. */
export interface PptxPatchOptions extends FrozenBlockExportVerificationOptions {
    /** Suggested output filename for fidelity reporting. */
    FileName?: string;
    /** `'clean'` (default) or `'markup'` (emits `ppt/comments/commentN.xml` + `commentAuthors.xml`). */
    ExportMode?: OfficeExportMode;
    /** Include hidden slides with `show="0"` instead of skipping them. */
    IncludeHiddenSlides?: boolean;
    /** Anchored MJ Slides comments to write in `'markup'` mode. */
    Comments?: readonly OfficeAnchoredCommentItem[];
    /** Fallback author name for newly emitted comment entries. */
    Author?: string;
}

/**
 * Lossless surgical `.pptx` patching & native PowerPoint comment adapter.
 *
 * When source parts and semantic targets still match, preserves untouched ZIP members byte-for-byte (`ppt/slideMasters/*`, `ppt/slideLayouts/*`,
 * `ppt/theme/*`, `ppt/media/*`, `ppt/charts/*`, `ppt/diagrams/*`, SmartArt, `<p:timing>` animations,
 * `<p:transition>` transitions, grouped shapes, drawings) while surgically updating edited `<p:sp>`
 * text shapes, speaker notes (`ppt/notesSlides/notesSlideN.xml`), slide visibility (`show="0"`),
 * and native PowerPoint comments (`ppt/comments/commentN.xml` + `ppt/commentAuthors.xml`).
 * Regeneration is explicitly reported when a target cannot be resolved or its frame changes.
 */
export class PptxPatchAdapter {
    public constructor() {}

    /**
     * Parses native PowerPoint comments from `ppt/comments/commentN.xml` and `ppt/commentAuthors.xml`
     * into structured anchored comment items (`AnchorKey = 'slide:N'`).
     */
    public ParsePptxComments(pptxBytes: Uint8Array | ArrayBuffer): OfficeAnchoredCommentItem[] {
        const entries = ExtractSafeZipArchive(pptxBytes);
        const authorsById = this.parseCommentAuthors(this.readText(entries, 'ppt/commentAuthors.xml'));
        const slideOrder = this.resolveOrderedSlidePaths(entries);
        const comments: OfficeAnchoredCommentItem[] = [];

        slideOrder.forEach((slidePath, idx) => {
            const slideRelsPath = this.relsPathFor(slidePath);
            const rels = ParseOfficeRelationshipsXml(this.readText(entries, slideRelsPath));
            const commentRel = rels.find((r) => r.Type === REL_TYPE_COMMENTS || r.Type.endsWith('/comments'));
            if (!commentRel) return;
            const commentPath = ResolveOfficeRelTarget(this.dirOf(slidePath), commentRel.Target);
            if (!commentPath) return;
            const xml = this.readText(entries, commentPath);
            if (!xml) return;

            const cmTags = this.extractAllFullTags(xml, 'p:cm');
            cmTags.forEach((cmTag, cIdx) => {
                const openEnd = cmTag.indexOf('>');
                const openTag = openEnd >= 0 ? cmTag.slice(0, openEnd + 1) : '';
                const authorId = ReadOfficeXmlAttr(openTag, 'authorId');
                const dt = ReadOfficeXmlAttr(openTag, 'dt') || new Date().toISOString();
                const cmIdx = ReadOfficeXmlAttr(openTag, 'idx') || String(cIdx + 1);
                const authorInfo = authorsById.get(authorId);
                const text = DecodeOfficeXml(this.extractTagInner(cmTag, 'p:text') ?? '').trim();
                if (!text) return;
                comments.push({
                    CommentID: `slide${idx + 1}-cm${cmIdx}`,
                    Author: authorInfo?.Name ?? 'PowerPoint Reviewer',
                    Initials: authorInfo?.Initials,
                    Date: dt,
                    BodyText: text,
                    AnchorKey: `slide:${idx + 1}`,
                });
            });
        });

        return comments;
    }

    /**
     * Surgically patches an existing `.pptx` archive with updated deck text, speaker notes,
     * slide visibility, and (in `'markup'` mode) native PowerPoint comments.
     */
    public PatchPptxBytes(
        originalPptxBytes: Uint8Array | ArrayBuffer,
        updatedDeck: SlideDeckSpec,
        options?: PptxPatchOptions
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        const fileName = options?.FileName ?? `${updatedDeck.Title || 'presentation'}.pptx`;
        const original = ExtractSafeZipArchive(originalPptxBytes);
        const metadata = ReadPptxMetadata(this.readText(original, customPath));
        // Generate the exact viewer-scoped native projection once. This shares pagination, rich runs,
        // tables and geometry with export, and is also the safe fallback for unsupported edits.
        const deck = this.exportedDeck(updatedDeck, metadata, options);
        const generated = ExtractSafeZipArchive(GetDefaultSlideDeckEngine().ExportDeckToPptxBytes(deck, {
            ...options, IncludeHiddenSlides: true, PatchPageOrder: this.nativePageOrder(original, metadata)
        }));
        const target = ReadPptxMetadata(this.readText(generated, customPath));
        const changed = new Set<string>();
        const warnings: OfficeFidelityWarning[] = [];
        const problem = this.patchPages(original, generated, metadata, target, changed, warnings);
        const entries = problem ? generated : original;
        const paths = this.resolveOrderedSlidePaths(entries);
        const pages = problem ? target.Slides : metadata.Slides;
        let commentsWritten = 0;
        if (options?.ExportMode === 'markup' && options.Comments?.length) {
            const result = this.applyCommentsToPackage(entries, paths, pages ?? [], options.Comments, options.Author);
            commentsWritten = result.Count;
            for (const part of result.MutatedParts) changed.add(part);
        }
        const preserved = problem ? [] : [...entries.keys()].filter(name => !changed.has(name)).sort();
        return {
            Bytes: BuildSafeZipArchive(Array.from(entries, ([Name, Data]) => ({ Name, Data }))),
            Report: this.report(fileName, paths.length, preserved, commentsWritten, warnings, problem)
        };
    }

    private report(fileName: string, count: number, preserved: string[], comments: number,
        warnings: OfficeFidelityWarning[], problem?: string): OfficeFidelityReport {
        const warning = `Regenerated ${fileName} because ${problem}. Native-only edits may be lost.`;
        return {
            Format: 'pptx', FileName: fileName, UsedLosslessPatch: !problem, PreservedPassThroughParts: preserved,
            HeadingsCount: count, TablesCount: 0, ItemCount: count, TrackedChangesCount: 0, CommentsCount: comments,
            RestoredMjBlocksCount: 0, RestoredDesignPresetID: null,
            Warnings: problem ? [{ Severity: 'warning', Code: 'PPTX_REGENERATED', Count: 1, Message: warning }] : warnings,
            SummaryText: problem ? warning : warnings.length ?
                `Patched ${fileName} with native formatting changes in ${warnings.length} text shapes.` :
                `Losslessly patched ${fileName} (${preserved.length} parts preserved byte-for-byte, ${comments} comments synced).`
        };
    }

    private exportedDeck(deck: SlideDeckSpec, meta: CustomPptxMeta, options?: PptxPatchOptions): SlideDeckSpec {
        if (options?.IncludeHiddenSlides) return deck;
        // By default keep existing parts when hiding them, but never introduce an omitted hidden page.
        const present = new Set(meta.Slides?.map(s => s?.SourceSlideID));
        return { ...deck, Slides: deck.Slides.filter(s => !s.Hidden ||
            (options?.IncludeHiddenSlides == null && present.has(s.SlideID))) };
    }

    private nativePageOrder(original: Archive, metadata: CustomPptxMeta) {
        const pages = metadata.Slides;
        const paths = this.resolveOrderedSlidePaths(original);
        if (!pages || pages.length !== paths.length) return;
        const positions = new Map(paths.map((path, index) => [path, index]));
        if (positions.size !== pages.length || pages.some(page => !positions.has(page?.PartPath))) return;
        return pages.map(page => ({ SlideID: page.SlideID, Position: positions.get(page.PartPath)! }));
    }

    private patchPages(original: Archive, generated: Archive, meta: CustomPptxMeta, target: CustomPptxMeta,
        changed: Set<string>, warnings: OfficeFidelityWarning[]): string | undefined {
        const paths = this.resolveOrderedSlidePaths(original);
        const pages = meta.Slides ?? [];
        const byIdentity = new Map<string, CustomPptxMetaSlide>();
        const missing = new Set(paths);
        for (const page of pages) {
            if (!page?.SourceSlideID || !missing.delete(page.PartPath)) return 'a slide part lacks unique source metadata';
            byIdentity.set(pageKey(page), page);
        }
        if (missing.size || byIdentity.size !== paths.length || paths.length !== target.Slides?.length) {
            return 'slide identity, pagination or hidden slide presence changed';
        }
        // A native reorder changes only presentation.xml. A new authored order requires changing
        // presentation.xml too, unless PowerPoint has already applied exactly that order.
        const orderedPaths = target.Slides.map(page => byIdentity.get(pageKey(page))?.PartPath);
        if (!orderedPaths.every((path, i) => path === pages[i].PartPath) &&
            !orderedPaths.every((path, i) => path === paths[i])) return 'the authored slide order or pagination changed';
        for (const next of target.Slides) {
            const key = pageKey(next);
            const page = byIdentity.get(key);
            if (!page || page.SlideID !== next.SlideID) return 'slide identity or pagination changed';
            byIdentity.delete(key);
            const problem = this.patchPage(original, generated, page, next, changed, warnings);
            if (problem) return problem;
        }
        const current = this.readText(original, customPath);
        this.updatePart(original, customPath, ReplacePptxMetadata(current, { ...target, Slides: pages }), changed);
        return this.patchDeckProperties(original, generated, changed);
    }

    private patchDeckProperties(original: Archive, generated: Archive, changed: Set<string>): string | undefined {
        const corePath = 'docProps/core.xml';
        const current = this.readText(original, corePath);
        const previous = this.extractFullTag(current, 'dc:title');
        const title = this.extractFullTag(this.readText(generated, corePath), 'dc:title');
        if (!previous || !title) return 'the native deck title property is missing';
        this.updatePart(original, corePath, current.replace(previous, () => title), changed);
        const size = (archive: Archive) => this.extractFullTag(this.readText(archive, 'ppt/presentation.xml'), 'p:sldSz');
        if (size(original) !== size(generated)) return 'the slide size changed';
        if (this.readText(original, 'ppt/theme/theme1.xml') !== this.readText(generated, 'ppt/theme/theme1.xml')) {
            return 'the native slide theme changed';
        }
        return;
    }

    private patchPage(original: Archive, generated: Archive, page: CustomPptxMetaSlide, next: CustomPptxMetaSlide,
        changed: Set<string>, warnings: OfficeFidelityWarning[]): string | undefined {
        const path = page.PartPath;
        const before = this.readText(original, path);
        const projection = this.readText(generated, next.PartPath);
        const relPath = this.relsPathFor(path);
        const existingRels = this.readText(original, relPath);
        const generatedRels = this.readText(generated, this.relsPathFor(next.PartPath));
        if (!before || !projection || !existingRels.includes('</Relationships>')) return 'a native slide or its relationships are missing';
        const links = new PptxPatchLinks(existingRels, generatedRels);
        const projected = links.Remap(projection);
        const result = this.patchShapes(before, projected, warnings);
        if ('Problem' in result) return result.Problem;
        if (page.Layout !== next.Layout || JSON.stringify(page.Regions) !== JSON.stringify(next.Regions) ||
            !this.sameGraphics(before, projected) || !this.sameResources(original, generated, path, next.PartPath)) {
            return 'the slide layout, table, chart or media changed';
        }
        const updated = result.Xml.replace(/<p:sld\b([^>]*)>/, (_, attrs: string) => {
            const clean = attrs.replace(/\s+show\s*=\s*["'][^"']*["']/i, '');
            return `<p:sld${clean}${next.Hidden ? ' show="0"' : ''}>`;
        });
        this.updatePart(original, path, updated, changed);
        this.updatePart(original, relPath, links.Relationships(before, updated), changed);
        Object.assign(page, next, { PartPath: path });
        return this.patchNotes(original, generated, path, next.PartPath, changed, warnings);
    }

    private updatePart(files: Archive, path: string, value: string, changed: Set<string>): void {
        if (value === this.readText(files, path)) return;
        files.set(path, EncodeUtf8(value));
        changed.add(path);
    }

    private sameGraphics(before: string, projected: string): boolean {
        return ['p:graphicFrame', 'p:pic', 'p:bg'].every(tag =>
            this.extractAllFullTags(before, tag).join('') === this.extractAllFullTags(projected, tag).join(''));
    }

    private sameResources(original: Archive, generated: Archive, path: string, nextPath: string): boolean {
        const resources = (archive: Archive, part: string) =>
            ParseOfficeRelationshipsXml(this.readText(archive, this.relsPathFor(part)))
                .filter(rel => /\/(chart|image)$/.test(rel.Type));
        const existing = new Map(resources(original, path).map(rel => [rel.Id, rel]));
        return resources(generated, nextPath).every(next => {
            const previous = existing.get(next.Id);
            if (!previous || previous.Type !== next.Type || previous.TargetMode === 'External') return false;
            const before = original.get(ResolveOfficeRelTarget(this.dirOf(path), previous.Target) ?? '');
            const after = generated.get(ResolveOfficeRelTarget(this.dirOf(nextPath), next.Target) ?? '');
            return !!before && !!after && before.length === after.length && before.every((byte, index) => byte === after[index]);
        });
    }

    private patchNotes(original: Archive, generated: Archive, path: string, nextPath: string,
        changed: Set<string>, warnings: OfficeFidelityWarning[]): string | undefined {
        const previous = this.resolveNotesSlidePath(original, path);
        const next = this.resolveNotesSlidePath(generated, nextPath);
        if (!previous && !next) return;
        if (!previous || !next) return 'speaker notes were added or removed';
        const result = this.patchShapes(this.readText(original, previous), this.readText(generated, next), warnings);
        if ('Problem' in result) return result.Problem;
        this.updatePart(original, previous, result.Xml, changed);
        return;
    }

    /** Semantic names identify authored shapes. Preserve all other XML, including native animation trees. */
    private patchShapes(before: string, projected: string, warnings: OfficeFidelityWarning[]): { Xml: string } | { Problem: string } {
        const targets = new Map<string, { body: string; transform: string | null }>();
        let moved: string | undefined;
        for (const shape of this.extractAllFullTags(projected, 'p:sp')) {
            const body = this.extractFullTag(shape, 'p:txBody');
            if (!body) continue;
            const name = ReadOfficeXmlAttr(this.extractFullTag(shape, 'p:cNvPr') ?? '', 'name');
            if (targets.has(name)) return { Problem: `ambiguous ${name} shape` };
            targets.set(name, { body, transform: this.extractFullTag(shape, 'a:xfrm') });
        }
        let cursor = 0;
        const parts: string[] = [];
        for (const span of this.collectTagSpans(before, 'p:sp')) {
            const shape = before.slice(span.Start, span.End);
            const name = ReadOfficeXmlAttr(this.extractFullTag(shape, 'p:cNvPr') ?? '', 'name');
            const target = targets.get(name);
            if (!target) {
                if (/^(?:Title$|Subtitle$|Notes$|mj:(?:part|region):|Metric(?:Value|Label|Delta|Narrative)-)/.test(name)) {
                    return { Problem: `the ${name} target was removed or duplicated` };
                }
                continue;
            }
            const body = this.extractFullTag(shape, 'p:txBody');
            if (!body) return { Problem: `the ${name} shape has no editable text` };
            targets.delete(name);
            if (target.transform !== this.extractFullTag(shape, 'a:xfrm')) moved = name;
            if (body === target.body || this.textSemantics(body) === this.textSemantics(target.body)) continue;
            if (this.replacesNativeFormatting(body, target.body)) warnings.push({
                Severity: 'warning', Code: 'PPTX_NATIVE_FORMATTING_REPLACED', Count: 1,
                Message: 'An edited text shape required replacing native PowerPoint formatting.'
            });
            parts.push(before.slice(cursor, span.Start), shape.replace(body, () => target.body));
            cursor = span.End;
        }
        if (targets.size) return { Problem: `the ${targets.keys().next().value} shape is missing` };
        if (moved) return { Problem: `the ${moved} text frame changed geometry` };
        return { Xml: parts.join('') + before.slice(cursor) };
    }

    /** Links have already been mapped to local relationship IDs. Ignore splits introduced by
     * native styling while keeping supported run properties and paragraph boundaries distinct. */
    private textSemantics(body: string): string {
        return JSON.stringify(this.extractAllFullTags(body, 'a:p').map(paragraph => {
            const props = this.extractFullTag(paragraph, 'a:pPr') ?? '';
            const list = this.extractFullTag(props, 'a:buAutoNum') ?? this.extractFullTag(props, 'a:buChar');
            const runs: { style: string; text: string }[] = [];
            for (const run of this.extractAllFullTags(paragraph, 'a:r')) {
                const text = DecodeOfficeXml(this.extractTagInner(run, 'a:t') ?? '');
                if (!text) continue;
                const properties = this.extractFullTag(run, 'a:rPr') ?? '';
                const link = ReadOfficeXmlAttr(this.extractFullTag(properties, 'a:hlinkClick') ?? '', 'r:id');
                const style = JSON.stringify([ReadPptxRunStyle(properties), link]);
                const previous = runs.at(-1);
                if (previous?.style === style) previous.text += text;
                else runs.push({ style, text });
            }
            return [list, list && ReadOfficeXmlAttr(props, 'lvl'), ReadOfficeXmlAttr(props, 'algn'), runs];
        }));
    }

    private replacesNativeFormatting(before: string, after: string): boolean {
        // Ignore changes to writer-supported emphasis, links and code. Any remaining old run
        // formatting absent from the replacement (underline, highlighting, etc.) is a loss.
        const styles = (body: string) => this.extractAllFullTags(body, 'a:rPr').map(props => props
            .replace(/\s+(?:b|i|strike)=(?:"[^"]*"|'[^']*')/g, '')
            .replace(/<a:hlinkClick\b[^>]*\/>/g, '')
            .replace(/<a:latin\b[^>]*typeface="Consolas"[^>]*\/>/g, ''));
        const replacement = new Set(styles(after));
        return styles(before).some(style => !replacement.has(style));
    }

    private applyCommentsToPackage(
        entries: Map<string, Uint8Array>,
        slidePaths: string[],
        pages: CustomPptxMetaSlide[],
        comments: readonly OfficeAnchoredCommentItem[],
        fallbackAuthor?: string
    ): { Count: number; MutatedParts: string[] } {
        const mutated: string[] = [];
        const authorsMap = new Map<string, { Id: number; Name: string; Initials: string }>();
        const getAuthorId = (name: string, initials?: string): number => {
            const key = name.trim().toLowerCase();
            const existing = authorsMap.get(key);
            if (existing) return existing.Id;
            const entry = {
                Id: authorsMap.size,
                Name: name.trim() || fallbackAuthor || 'MemberJunction',
                Initials: (initials || name.trim().slice(0, 2) || 'MJ').toUpperCase(),
            };
            authorsMap.set(key, entry);
            return entry.Id;
        };

        const commentsBySlideIdx = new Map<number, OfficeAnchoredCommentItem[]>();
        for (const comment of comments) {
            let slideIdx = 0;
            if (comment.AnchorKey) {
                const m = /^slide:(\d+)$/i.exec(comment.AnchorKey.trim());
                if (m) {
                    slideIdx = Math.max(0, Math.min(slidePaths.length - 1, Number.parseInt(m[1], 10) - 1));
                } else {
                    const matched = pages.find(s => s.SlideID === comment.AnchorKey || comment.AnchorKey?.startsWith(`${s.SlideID}:`));
                    if (matched) slideIdx = slidePaths.indexOf(matched.PartPath);
                }
            }
            const bucket = commentsBySlideIdx.get(slideIdx) ?? [];
            bucket.push(comment);
            commentsBySlideIdx.set(slideIdx, bucket);
        }

        let totalWritten = 0;
        let ctXml = this.readText(entries, '[Content_Types].xml');

        for (const [slideIdx, slideComments] of commentsBySlideIdx.entries()) {
            const slidePath = slidePaths[slideIdx];
            if (!slidePath) continue;
            const commentPath = `ppt/comments/comment${slideIdx + 1}.xml`;
            const cmXmlNodes = slideComments.map((cm, cIdx) => {
                const authorId = getAuthorId(cm.Author || fallbackAuthor || 'MemberJunction', cm.Initials);
                const dt = EscapeOfficeXml(cm.Date || new Date().toISOString());
                return (
                    `<p:cm authorId="${authorId}" dt="${dt}" idx="${cIdx + 1}">` +
                    `<p:pos x="120000" y="${120000 + cIdx * 360000}"/>` +
                    `<p:text>${EscapeOfficeXml(cm.BodyText)}</p:text>` +
                    '</p:cm>'
                );
            });
            const commentPartXml =
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
                cmXmlNodes.join('') +
                '</p:cmLst>';
            entries.set(commentPath, EncodeUtf8(commentPartXml));
            mutated.push(commentPath);

            const slideRelsPath = this.relsPathFor(slidePath);
            const relUpdated = EnsureOfficeRelationship(
                this.readText(entries, slideRelsPath),
                REL_TYPE_COMMENTS,
                `../comments/comment${slideIdx + 1}.xml`
            );
            entries.set(slideRelsPath, EncodeUtf8(relUpdated.Xml));
            mutated.push(slideRelsPath);

            ctXml = EnsureContentTypeOverride(ctXml, `/${commentPath}`, CT_COMMENTS);
            totalWritten += slideComments.length;
        }

        if (authorsMap.size > 0) {
            const authorNodes = Array.from(authorsMap.values())
                .map(
                    (a) =>
                        `<p:cmAuthor id="${a.Id}" name="${EscapeOfficeXml(a.Name)}" initials="${EscapeOfficeXml(a.Initials)}" lastIdx="0" clrIdx="${a.Id}"/>`
                )
                .join('');
            const authorsXml =
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<p:cmAuthorLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
                authorNodes +
                '</p:cmAuthorLst>';
            entries.set('ppt/commentAuthors.xml', EncodeUtf8(authorsXml));
            mutated.push('ppt/commentAuthors.xml');

            const presRelsPath = 'ppt/_rels/presentation.xml.rels';
            const presRelsUpdated = EnsureOfficeRelationship(
                this.readText(entries, presRelsPath),
                REL_TYPE_COMMENT_AUTHORS,
                'commentAuthors.xml'
            );
            entries.set(presRelsPath, EncodeUtf8(presRelsUpdated.Xml));
            mutated.push(presRelsPath);

            ctXml = EnsureContentTypeOverride(ctXml, '/ppt/commentAuthors.xml', CT_COMMENT_AUTHORS);
        }

        if (ctXml) {
            entries.set('[Content_Types].xml', EncodeUtf8(ctXml));
            mutated.push('[Content_Types].xml');
        }

        return { Count: totalWritten, MutatedParts: mutated };
    }

    private parseCommentAuthors(xml: string): Map<string, { Name: string; Initials?: string }> {
        const map = new Map<string, { Name: string; Initials?: string }>();
        if (!xml) return map;
        const tags = this.extractAllFullTags(xml, 'p:cmAuthor');
        for (const tag of tags) {
            const id = ReadOfficeXmlAttr(tag, 'id');
            const name = ReadOfficeXmlAttr(tag, 'name');
            const initials = ReadOfficeXmlAttr(tag, 'initials') || undefined;
            if (id) map.set(id, { Name: name || 'PowerPoint Reviewer', Initials: initials });
        }
        return map;
    }

    private resolveOrderedSlidePaths(entries: Map<string, Uint8Array>): string[] {
        const presXml = this.readText(entries, 'ppt/presentation.xml');
        const presRels = ParseOfficeRelationshipsXml(this.readText(entries, 'ppt/_rels/presentation.xml.rels'));
        const byRelId = new Map<string, string>();
        for (const rel of presRels) {
            if (rel.Type === REL_TYPE_SLIDE || rel.Type.endsWith('/slide')) {
                const resolved = ResolveOfficeRelTarget('ppt', rel.Target);
                if (resolved) byRelId.set(rel.Id, resolved);
            }
        }
        const sldIdTags = this.extractAllFullTags(presXml, 'p:sldId');
        const ordered: string[] = [];
        for (const tag of sldIdTags) {
            const rId = ReadOfficeXmlAttr(tag, 'r:id') || ReadOfficeXmlAttr(tag, 'id');
            const path = byRelId.get(rId);
            if (path && entries.has(path)) ordered.push(path);
        }
        if (ordered.length > 0) return ordered;
        return Array.from(entries.keys())
            .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }

    private resolveNotesSlidePath(entries: Map<string, Uint8Array>, slidePath: string): string | null {
        const rels = ParseOfficeRelationshipsXml(this.readText(entries, this.relsPathFor(slidePath)));
        const notesRel = rels.find((r) => r.Type === REL_TYPE_NOTES_SLIDE || r.Type.endsWith('/notesSlide'));
        if (!notesRel) return null;
        return ResolveOfficeRelTarget(this.dirOf(slidePath), notesRel.Target);
    }

    private relsPathFor(partPath: string): string {
        const dir = this.dirOf(partPath);
        const file = partPath.slice(dir ? dir.length + 1 : 0);
        return dir ? `${dir}/_rels/${file}.rels` : `_rels/${file}.rels`;
    }

    private dirOf(partPath: string): string {
        const idx = partPath.lastIndexOf('/');
        return idx >= 0 ? partPath.slice(0, idx) : '';
    }

    private readText(entries: Map<string, Uint8Array>, path: string): string {
        const bytes = entries.get(path);
        return bytes ? DecodeUtf8(bytes) : '';
    }

    private findNextOpenTag(xml: string, tagName: string, startPos: number): number {
        const needle = `<${tagName}`;
        let cursor = startPos;
        while (cursor < xml.length) {
            const idx = xml.indexOf(needle, cursor);
            if (idx < 0) return -1;
            const after = xml[idx + needle.length] ?? '';
            if (after === '>' || after === '/' || /\s/.test(after)) return idx;
            cursor = idx + needle.length;
        }
        return -1;
    }

    private findMatchingCloseTag(xml: string, tagName: string, openPos: number): number {
        const gt = xml.indexOf('>', openPos);
        if (gt < 0) return -1;
        if (xml[gt - 1] === '/') return gt + 1;
        let depth = 1;
        let cursor = gt + 1;
        const closeToken = `</${tagName}>`;
        while (depth > 0 && cursor < xml.length) {
            const nextOpen = this.findNextOpenTag(xml, tagName, cursor);
            const nextClose = xml.indexOf(closeToken, cursor);
            if (nextClose < 0) return -1;
            if (nextOpen >= 0 && nextOpen < nextClose) {
                const nGt = xml.indexOf('>', nextOpen);
                if (nGt < 0) return -1;
                if (xml[nGt - 1] !== '/') depth++;
                cursor = nGt + 1;
            } else {
                depth--;
                cursor = nextClose + closeToken.length;
            }
        }
        return cursor;
    }

    private collectTagSpans(xml: string, tagName: string): Array<{ Start: number; End: number }> {
        const spans: Array<{ Start: number; End: number }> = [];
        let cursor = 0;
        while (cursor < xml.length) {
            const start = this.findNextOpenTag(xml, tagName, cursor);
            if (start < 0) break;
            const end = this.findMatchingCloseTag(xml, tagName, start);
            if (end < 0) break;
            spans.push({ Start: start, End: end });
            cursor = end;
        }
        return spans;
    }

    private extractFullTag(xml: string, tagName: string): string | null {
        const start = this.findNextOpenTag(xml, tagName, 0);
        if (start < 0) return null;
        const end = this.findMatchingCloseTag(xml, tagName, start);
        return end > start ? xml.slice(start, end) : null;
    }

    private extractTagInner(xml: string, tagName: string): string | null {
        const full = this.extractFullTag(xml, tagName);
        if (!full) return null;
        const gt = full.indexOf('>');
        if (gt < 0 || full[gt - 1] === '/') return '';
        const closeIdx = full.lastIndexOf(`</${tagName}>`);
        return closeIdx > gt ? full.slice(gt + 1, closeIdx) : '';
    }

    private extractAllFullTags(xml: string, tagName: string): string[] {
        return this.collectTagSpans(xml, tagName).map((s) => xml.slice(s.Start, s.End));
    }
}

let defaultPptxPatchAdapter: PptxPatchAdapter | null = null;

/** Returns a shared L0 {@link PptxPatchAdapter} instance for pure L0 callers. */
export function GetDefaultPptxPatchAdapter(): PptxPatchAdapter {
    if (!defaultPptxPatchAdapter) {
        defaultPptxPatchAdapter = new PptxPatchAdapter();
    }
    return defaultPptxPatchAdapter;
}
