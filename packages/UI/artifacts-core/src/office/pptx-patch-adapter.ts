import { GroupPptxRegionContent, PptxProseParagraphs, PptxProseShapeName } from '../slides/slide-pptx-content.js';
import type { SlideDeckSpec, SlideSpec } from '../slides/slide-deck-engine.js';
import type {
    OfficeAnchoredCommentItem,
    OfficeExportMode,
    OfficeFidelityReport,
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
    type OfficeZipEntry,
} from './office-zip-util.js';

const REL_TYPE_COMMENT_AUTHORS =
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors';
const REL_TYPE_COMMENTS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const REL_TYPE_NOTES_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide';
const REL_TYPE_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const CT_COMMENT_AUTHORS = 'application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml';
const CT_COMMENTS = 'application/vnd.openxmlformats-officedocument.presentationml.comments+xml';

/** Options controlling {@link PptxPatchAdapter.PatchPptxBytes}. */
export interface PptxPatchOptions {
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
 * Preserves EVERY untouched ZIP member byte-for-byte (`ppt/slideMasters/*`, `ppt/slideLayouts/*`,
 * `ppt/theme/*`, `ppt/media/*`, `ppt/charts/*`, `ppt/diagrams/*`, SmartArt, `<p:timing>` animations,
 * `<p:transition>` transitions, grouped shapes, drawings) while surgically updating edited `<p:sp>`
 * text shapes, speaker notes (`ppt/notesSlides/notesSlideN.xml`), slide visibility (`show="0"`),
 * and native PowerPoint comments (`ppt/comments/commentN.xml` + `ppt/commentAuthors.xml`).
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
        const exportMode = options?.ExportMode ?? 'clean';
        const entries = ExtractSafeZipArchive(originalPptxBytes);
        const slidePaths = this.resolveOrderedSlidePaths(entries);
        const mutatedParts = new Set<string>();
        let commentsWritten = 0;
        let slidesPatched = 0;

        updatedDeck.Slides.forEach((slide, idx) => {
            const slidePath = slidePaths[idx];
            if (!slidePath) return;
            const origSlideXml = this.readText(entries, slidePath);
            if (!origSlideXml) return;

            const patchedSlideXml = this.patchSingleSlideXml(origSlideXml, slide);
            if (patchedSlideXml !== origSlideXml) {
                entries.set(slidePath, EncodeUtf8(patchedSlideXml));
                mutatedParts.add(slidePath);
                slidesPatched++;
            }

            if (typeof slide.SpeakerNotes === 'string') {
                const notesPath = this.resolveNotesSlidePath(entries, slidePath);
                if (notesPath) {
                    const origNotesXml = this.readText(entries, notesPath);
                    const nextNotesXml = this.patchNotesSlideXml(origNotesXml, slide.SpeakerNotes);
                    if (nextNotesXml !== origNotesXml) {
                        entries.set(notesPath, EncodeUtf8(nextNotesXml));
                        mutatedParts.add(notesPath);
                    }
                }
            }
        });

        if (exportMode === 'markup' && options?.Comments && options.Comments.length > 0) {
            const injected = this.applyCommentsToPackage(entries, slidePaths, updatedDeck, options.Comments, options.Author);
            commentsWritten = injected.Count;
            for (const part of injected.MutatedParts) {
                mutatedParts.add(part);
            }
        }

        const outEntries: OfficeZipEntry[] = [];
        const preservedParts: string[] = [];
        for (const [name, data] of entries.entries()) {
            outEntries.push({ Name: name, Data: data });
            if (!mutatedParts.has(name)) {
                preservedParts.push(name);
            }
        }

        return {
            Bytes: BuildSafeZipArchive(outEntries),
            Report: {
                Format: 'pptx',
                FileName: fileName,
                UsedLosslessPatch: true,
                PreservedPassThroughParts: preservedParts.sort(),
                HeadingsCount: updatedDeck.Slides.length,
                TablesCount: 0,
                ItemCount: updatedDeck.Slides.length,
                TrackedChangesCount: 0,
                CommentsCount: commentsWritten,
                RestoredMjBlocksCount: 0,
                RestoredDesignPresetID: null,
                Warnings: [],
                SummaryText: `Losslessly patched ${fileName} (${preservedParts.length} parts preserved byte-for-byte, ${slidesPatched} slide(s) updated, ${commentsWritten} comments synced).`,
            },
        };
    }

    private semanticText(slide: SlideSpec): Map<string, string> {
        const targets = new Map<string, string>([
            ['Title', slide.Title], ['Subtitle', slide.Subtitle ?? ''],
            ['mj:title', slide.Title], ['mj:subtitle', slide.Subtitle ?? '']
        ]);
        for (const region of slide.Regions) {
            const key = region.RegionID;
            const metric = region.Kind === 'big-number' && !region.BlockSpec;
            if (metric) {
                targets.set(`MetricValue-${key}`, region.BigNumberValue ?? '');
                targets.set(`MetricLabel-${key}`, region.BigNumberLabel || region.Label);
                targets.set(`MetricDelta-${key}`, region.BigNumberDelta ?? '');
            }
            const groups = GroupPptxRegionContent(region);
            if (!groups.length) targets.set(metric ? `MetricNarrative-${key}` : `mj:region:${key}`, '');
            groups.forEach((group, part) => {
                if (group[0].Type === 'mj-block' || group[0].Type === 'table') return;
                const { paragraphs } = PptxProseParagraphs(slide, region, group, !part, part === groups.length - 1);
                const name = metric ? `MetricNarrative-${key}` : PptxProseShapeName(region, part, groups.length);
                targets.set(name, paragraphs.map(p => p.Runs.map(run => run.Text).join('')).join('\n'));
            });
        }
        return targets;
    }

    private patchSingleSlideXml(origSlideXml: string, slide: SlideSpec): string {
        let xml = origSlideXml;
        // Update hidden/show attribute cleanly on <p:sld>
        if (typeof slide.Hidden === 'boolean') {
            xml = xml.replace(/<p:sld\b([^>]*)>/, (full, attrs: string) => {
                const withoutShow = attrs.replace(/\s+show="[01]"/i, '');
                return slide.Hidden ? `<p:sld${withoutShow} show="0">` : `<p:sld${withoutShow}>`;
            });
        }

        const targets = this.semanticText(slide);
        const shapes = this.collectTagSpans(xml, 'p:sp').map(span => {
            const rawSp = xml.slice(span.Start, span.End);
            const name = ReadOfficeXmlAttr(this.extractFullTag(rawSp, 'p:cNvPr') ?? '', 'name');
            const placeholder = ReadOfficeXmlAttr(this.extractFullTag(rawSp, 'p:ph') ?? '', 'type');
            return { span, rawSp, name, placeholder };
        });
        const names = new Set(shapes.map(shape => shape.name));
        // Only external, recognized body placeholders need positional assignment.
        const fallback = slide.Regions.map(r => `mj:region:${r.RegionID}`).filter(name => targets.has(name) && !names.has(name));
        const replacements: Array<{ Start: number; End: number; Text: string }> = [];
        let bodyIndex = 0;
        for (const { span, rawSp, name, placeholder } of shapes) {
            if (!rawSp.includes('<p:txBody')) continue;
            if (/^(?:mj:(?:decor|footer|master):|MJBlock-|InlineBlock-|MJImage-|MasterHeader$|BrandWordmark$|Footer$|SectionOrdinal$|TimelineNode-)/.test(name)) continue;
            let nextText = targets.get(name);
            if (nextText === undefined && !name.startsWith('mj:')) {
                if (placeholder === 'title' || placeholder === 'ctrTitle') nextText = slide.Title;
                else if (placeholder === 'subTitle') nextText = slide.Subtitle ?? '';
                else if (placeholder === 'body') nextText = targets.get(fallback[bodyIndex++]);
            }
            if (nextText === undefined) continue;
            const existingText = this.extractAllFullTags(rawSp, 'a:p').map(p => this.extractAllTextRuns(p)).join('\n');
            if (existingText === nextText) continue;
            const patchedSp = this.replaceFirstTextRunPreservingFormatting(rawSp, nextText);
            if (patchedSp !== rawSp) {
                replacements.push({ Start: span.Start, End: span.End, Text: patchedSp });
            }
        }

        for (let i = replacements.length - 1; i >= 0; i--) {
            const rep = replacements[i];
            xml = xml.slice(0, rep.Start) + rep.Text + xml.slice(rep.End);
        }
        return xml;
    }

    private replaceFirstTextRunPreservingFormatting(shapeXml: string, nextText: string): string {
        const txBodyOpen = shapeXml.indexOf('<p:txBody');
        const txBodyClose = shapeXml.indexOf('</p:txBody>', txBodyOpen);
        if (txBodyOpen < 0 || txBodyClose < 0) return shapeXml;

        const firstParagraph = this.extractFullTag(shapeXml.slice(txBodyOpen, txBodyClose), 'a:p');
        const firstRPr = firstParagraph ? (this.extractFullTag(firstParagraph, 'a:rPr') ?? '') : '';
        const firstPPr = firstParagraph ? (this.extractFullTag(firstParagraph, 'a:pPr') ?? '') : '';
        const bodyPr = this.extractFullTag(shapeXml.slice(txBodyOpen, txBodyClose), 'a:bodyPr') ?? '<a:bodyPr/>';
        const lstStyle = this.extractFullTag(shapeXml.slice(txBodyOpen, txBodyClose), 'a:lstStyle') ?? '<a:lstStyle/>';

        const lines = String(nextText ?? '').replace(/\r\n/g, '\n').split('\n');
        const parasXml = lines
            .map((line) => `<a:p>${firstPPr}<a:r>${firstRPr}<a:t>${EscapeOfficeXml(line)}</a:t></a:r></a:p>`)
            .join('');
        const nextTxBody = `<p:txBody>${bodyPr}${lstStyle}${parasXml}`;
        return shapeXml.slice(0, txBodyOpen) + nextTxBody + shapeXml.slice(txBodyClose);
    }

    private patchNotesSlideXml(origNotesXml: string, speakerNotes: string): string {
        if (!origNotesXml.includes('<p:txBody')) return origNotesXml;
        const spTags = this.collectTagSpans(origNotesXml, 'p:sp');
        // Second text shape in notes slide is typically body notes placeholder; fallback to last text shape
        const textShapes = spTags.filter((s) => origNotesXml.slice(s.Start, s.End).includes('<p:txBody'));
        const target = textShapes.length > 1 ? textShapes[textShapes.length - 1] : textShapes[0];
        if (!target) return origNotesXml;
        const raw = origNotesXml.slice(target.Start, target.End);
        const patched = this.replaceFirstTextRunPreservingFormatting(raw, speakerNotes);
        return origNotesXml.slice(0, target.Start) + patched + origNotesXml.slice(target.End);
    }

    private applyCommentsToPackage(
        entries: Map<string, Uint8Array>,
        slidePaths: string[],
        deck: SlideDeckSpec,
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
                    const matched = deck.Slides.findIndex((s) => s.SlideID === comment.AnchorKey || comment.AnchorKey?.startsWith(`${s.SlideID}:`));
                    if (matched >= 0) slideIdx = matched;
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

    private extractAllTextRuns(xml: string): string {
        const parts: string[] = [];
        let cursor = 0;
        while (cursor < xml.length) {
            const open = xml.indexOf('<a:t', cursor);
            if (open < 0) break;
            const after = xml[open + 4] ?? '';
            if (after !== '>' && after !== '/' && !/\s/.test(after)) {
                cursor = open + 4;
                continue;
            }
            const gt = xml.indexOf('>', open);
            if (gt < 0) break;
            if (xml[gt - 1] === '/') {
                cursor = gt + 1;
                continue;
            }
            const close = xml.indexOf('</a:t>', gt + 1);
            if (close < 0) break;
            parts.push(DecodeOfficeXml(xml.slice(gt + 1, close)));
            cursor = close + 6;
        }
        return parts.join('');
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
