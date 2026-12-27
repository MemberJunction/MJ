import type { OfficeAnchoredCommentItem } from './office-round-trip-types.js';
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
    StripXmlTagsLinear,
    type OfficeZipEntry,
} from './office-zip-util.js';

const REL_TYPE_COMMENTS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const REL_TYPE_THREADED_COMMENTS =
    'http://schemas.microsoft.com/office/2017/10/relationships/threadedComment';
const REL_TYPE_PERSONS = 'http://schemas.microsoft.com/office/2017/10/relationships/person';
const CT_COMMENTS = 'application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml';
const CT_THREADED_COMMENTS = 'application/vnd.ms-excel.threadedcomments+xml';
const CT_PERSONS = 'application/vnd.ms-excel.person+xml';

/**
 * Bidirectional native Excel comment sync helper supporting both legacy notes
 * (`xl/commentsN.xml`) and modern Excel threaded comments (`xl/threadedComments/threadedCommentN.xml`
 * + `xl/persons/person.xml`).
 */
export class XlsxCommentSyncAdapter {
    public constructor() {}

    /**
     * Parses both legacy `xl/commentsN.xml` and modern `xl/threadedComments/threadedCommentN.xml`
     * comments from an `.xlsx` archive into structured `SheetRange` anchored comment threads.
     */
    public ParseXlsxComments(xlsxBytes: Uint8Array | ArrayBuffer): OfficeAnchoredCommentItem[] {
        const entries = ExtractSafeZipArchive(xlsxBytes);
        const persons = this.parsePersons(this.readText(entries, 'xl/persons/person.xml'));
        const sheets = this.resolveSheetInfo(entries);
        const allComments: OfficeAnchoredCommentItem[] = [];

        for (const sheet of sheets) {
            const rels = ParseOfficeRelationshipsXml(this.readText(entries, this.relsPathFor(sheet.Path)));
            const legacyRel = rels.find((r) => r.Type === REL_TYPE_COMMENTS || r.Type.endsWith('/comments'));
            if (legacyRel) {
                const cPath = ResolveOfficeRelTarget(this.dirOf(sheet.Path), legacyRel.Target);
                if (cPath) {
                    allComments.push(...this.parseLegacyCommentsXml(this.readText(entries, cPath), sheet.Name));
                }
            }
            const threadedRel = rels.find(
                (r) => r.Type === REL_TYPE_THREADED_COMMENTS || r.Type.endsWith('/threadedComment')
            );
            if (threadedRel) {
                const tPath = ResolveOfficeRelTarget(this.dirOf(sheet.Path), threadedRel.Target);
                if (tPath) {
                    allComments.push(
                        ...this.parseThreadedCommentsXml(this.readText(entries, tPath), sheet.Name, persons)
                    );
                }
            }
        }
        return allComments;
    }

    /**
     * Injects or updates native Excel comments (`xl/commentsN.xml` + `xl/threadedComments/threadedCommentN.xml`
     * + `xl/persons/person.xml`) inside an `.xlsx` archive without touching any other worksheet,
     * formula, chart, or media entry.
     */
    public ApplyCommentsToXlsxBytes(
        xlsxBytes: Uint8Array | ArrayBuffer,
        comments: readonly OfficeAnchoredCommentItem[],
        fallbackAuthor = 'MemberJunction'
    ): { Bytes: Uint8Array; CommentsWritten: number } {
        if (!comments || comments.length === 0) {
            const raw = xlsxBytes instanceof Uint8Array ? xlsxBytes : new Uint8Array(xlsxBytes);
            return { Bytes: raw, CommentsWritten: 0 };
        }
        const entries = ExtractSafeZipArchive(xlsxBytes);
        const sheets = this.resolveSheetInfo(entries);
        if (sheets.length === 0) {
            return { Bytes: xlsxBytes instanceof Uint8Array ? xlsxBytes : new Uint8Array(xlsxBytes), CommentsWritten: 0 };
        }

        const commentsBySheet = this.groupCommentsBySheet(comments, sheets);
        let ctXml = this.readText(entries, '[Content_Types].xml');
        const personIdByName = new Map<string, { Id: string; Name: string }>();
        const getPersonId = (name: string): string => {
            const clean = (name || fallbackAuthor).trim() || fallbackAuthor;
            const key = clean.toLowerCase();
            const existing = personIdByName.get(key);
            if (existing) return existing.Id;
            const id = `{00000000-0000-4000-8000-${String(personIdByName.size + 1).padStart(12, '0')}}`;
            personIdByName.set(key, { Id: id, Name: clean });
            return id;
        };

        let written = 0;
        for (const [sheetIdx, items] of commentsBySheet.entries()) {
            const sheet = sheets[sheetIdx];
            const num = sheetIdx + 1;
            const legacyPath = `xl/comments${num}.xml`;
            const threadedPath = `xl/threadedComments/threadedComment${num}.xml`;

            entries.set(legacyPath, EncodeUtf8(this.buildLegacyCommentsXml(items, fallbackAuthor)));
            entries.set(threadedPath, EncodeUtf8(this.buildThreadedCommentsXml(items, getPersonId, fallbackAuthor)));

            const wsRelsPath = this.relsPathFor(sheet.Path);
            let wsRels = this.readText(entries, wsRelsPath);
            wsRels = EnsureOfficeRelationship(wsRels, REL_TYPE_COMMENTS, `../comments${num}.xml`).Xml;
            wsRels = EnsureOfficeRelationship(
                wsRels,
                REL_TYPE_THREADED_COMMENTS,
                `../threadedComments/threadedComment${num}.xml`
            ).Xml;
            entries.set(wsRelsPath, EncodeUtf8(wsRels));

            ctXml = EnsureContentTypeOverride(ctXml, `/${legacyPath}`, CT_COMMENTS);
            ctXml = EnsureContentTypeOverride(ctXml, `/${threadedPath}`, CT_THREADED_COMMENTS);
            written += items.length;
        }

        if (personIdByName.size > 0) {
            const personNodes = Array.from(personIdByName.values())
                .map(
                    (p) =>
                        `<person displayName="${EscapeOfficeXml(p.Name)}" id="${p.Id}" userId="${EscapeOfficeXml(p.Name)}" providerId="None"/>`
                )
                .join('');
            const personsXml =
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">' +
                personNodes +
                '</personList>';
            entries.set('xl/persons/person.xml', EncodeUtf8(personsXml));
            const wbRelsPath = 'xl/_rels/workbook.xml.rels';
            const wbRels = EnsureOfficeRelationship(
                this.readText(entries, wbRelsPath),
                REL_TYPE_PERSONS,
                'persons/person.xml'
            ).Xml;
            entries.set(wbRelsPath, EncodeUtf8(wbRels));
            ctXml = EnsureContentTypeOverride(ctXml, '/xl/persons/person.xml', CT_PERSONS);
        }

        if (ctXml) {
            entries.set('[Content_Types].xml', EncodeUtf8(ctXml));
        }

        const outEntries: OfficeZipEntry[] = [];
        for (const [name, data] of entries.entries()) {
            outEntries.push({ Name: name, Data: data });
        }
        return { Bytes: BuildSafeZipArchive(outEntries), CommentsWritten: written };
    }

    private parseLegacyCommentsXml(xml: string, sheetName: string): OfficeAnchoredCommentItem[] {
        if (!xml) return [];
        const authors = this.extractAllFullTags(xml, 'author').map((a) =>
            DecodeOfficeXml(this.stripTags(a)).trim()
        );
        const nodes = this.extractAllFullTags(xml, 'comment');
        return nodes.map((node, idx) => {
            const openEnd = node.indexOf('>');
            const openTag = openEnd >= 0 ? node.slice(0, openEnd + 1) : '';
            const ref = ReadOfficeXmlAttr(openTag, 'ref') || 'A1';
            const authorId = Number.parseInt(ReadOfficeXmlAttr(openTag, 'authorId') || '0', 10);
            const author = authors[authorId] || 'Excel Reviewer';
            const text = DecodeOfficeXml(this.stripTags(this.extractTagInner(node, 'text') ?? '')).trim();
            return {
                CommentID: `${sheetName}!${ref}-legacy-${idx + 1}`,
                Author: author,
                Date: new Date().toISOString(),
                BodyText: text,
                AnchorKey: `${sheetName}!${ref}`,
            };
        });
    }

    private parseThreadedCommentsXml(
        xml: string,
        sheetName: string,
        persons: Map<string, string>
    ): OfficeAnchoredCommentItem[] {
        if (!xml) return [];
        const nodes = this.extractAllFullTags(xml, 'threadedComment');
        const roots = new Map<string, OfficeAnchoredCommentItem>();
        const replies: Array<{ ParentID: string; Author: string; Date: string; BodyText: string }> = [];

        for (const node of nodes) {
            const openEnd = node.indexOf('>');
            const openTag = openEnd >= 0 ? node.slice(0, openEnd + 1) : '';
            const id = ReadOfficeXmlAttr(openTag, 'id');
            const parentId = ReadOfficeXmlAttr(openTag, 'parentId');
            const ref = ReadOfficeXmlAttr(openTag, 'ref') || 'A1';
            const dt = ReadOfficeXmlAttr(openTag, 'dT') || new Date().toISOString();
            const personId = ReadOfficeXmlAttr(openTag, 'personId');
            const done = ReadOfficeXmlAttr(openTag, 'done') === '1';
            const author = persons.get(personId) ?? 'Excel Reviewer';
            const text = DecodeOfficeXml(this.extractTagInner(node, 'text') ?? '').trim();

            if (parentId) {
                replies.push({ ParentID: parentId, Author: author, Date: dt, BodyText: text });
            } else {
                roots.set(id, {
                    CommentID: id || `${sheetName}!${ref}-thr-${roots.size + 1}`,
                    Author: author,
                    Date: dt,
                    BodyText: text,
                    AnchorKey: `${sheetName}!${ref}`,
                    IsResolved: done,
                    Replies: [],
                });
            }
        }

        for (const reply of replies) {
            const root = roots.get(reply.ParentID);
            if (root) {
                root.Replies = root.Replies ?? [];
                root.Replies.push({ Author: reply.Author, Date: reply.Date, BodyText: reply.BodyText });
            }
        }
        return Array.from(roots.values());
    }

    private parsePersons(xml: string): Map<string, string> {
        const map = new Map<string, string>();
        if (!xml) return map;
        for (const tag of this.extractAllFullTags(xml, 'person')) {
            const id = ReadOfficeXmlAttr(tag, 'id');
            const name = ReadOfficeXmlAttr(tag, 'displayName') || ReadOfficeXmlAttr(tag, 'userId');
            if (id) map.set(id, name || 'Excel Reviewer');
        }
        return map;
    }

    private buildLegacyCommentsXml(items: OfficeAnchoredCommentItem[], fallbackAuthor: string): string {
        const authors: string[] = [];
        const authorIndex = new Map<string, number>();
        const getAuthorIdx = (name: string): number => {
            const clean = (name || fallbackAuthor).trim() || fallbackAuthor;
            const existing = authorIndex.get(clean.toLowerCase());
            if (existing !== undefined) return existing;
            const idx = authors.length;
            authors.push(clean);
            authorIndex.set(clean.toLowerCase(), idx);
            return idx;
        };
        const commentTags = items
            .map((cm) => {
                const ref = this.extractCellRef(cm.AnchorKey);
                const aIdx = getAuthorIdx(cm.Author);
                return `<comment ref="${EscapeOfficeXml(ref)}" authorId="${aIdx}"><text><r><t xml:space="preserve">${EscapeOfficeXml(cm.BodyText)}</t></r></text></comment>`;
            })
            .join('');
        const authorTags = authors.map((a) => `<author>${EscapeOfficeXml(a)}</author>`).join('');
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            `<authors>${authorTags}</authors><commentList>${commentTags}</commentList></comments>`
        );
    }

    private buildThreadedCommentsXml(
        items: OfficeAnchoredCommentItem[],
        getPersonId: (name: string) => string,
        fallbackAuthor: string
    ): string {
        const tags: string[] = [];
        items.forEach((cm, idx) => {
            const ref = this.extractCellRef(cm.AnchorKey);
            const rootId = `{10000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}}`;
            const dt = EscapeOfficeXml(cm.Date || new Date().toISOString());
            const doneAttr = cm.IsResolved ? ' done="1"' : '';
            tags.push(
                `<threadedComment ref="${EscapeOfficeXml(ref)}" dT="${dt}" personId="${getPersonId(cm.Author || fallbackAuthor)}" id="${rootId}"${doneAttr}>` +
                    `<text>${EscapeOfficeXml(cm.BodyText)}</text></threadedComment>`
            );
            (cm.Replies ?? []).forEach((reply, rIdx) => {
                const replyId = `{20000000-0000-4000-8000-${String(idx * 100 + rIdx + 1).padStart(12, '0')}}`;
                tags.push(
                    `<threadedComment ref="${EscapeOfficeXml(ref)}" dT="${EscapeOfficeXml(reply.Date || dt)}" personId="${getPersonId(reply.Author || fallbackAuthor)}" id="${replyId}" parentId="${rootId}">` +
                        `<text>${EscapeOfficeXml(reply.BodyText)}</text></threadedComment>`
                );
            });
        });
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">' +
            tags.join('') +
            '</ThreadedComments>'
        );
    }

    private groupCommentsBySheet(
        comments: readonly OfficeAnchoredCommentItem[],
        sheets: Array<{ Name: string; Path: string }>
    ): Map<number, OfficeAnchoredCommentItem[]> {
        const map = new Map<number, OfficeAnchoredCommentItem[]>();
        for (const cm of comments) {
            let targetIdx = 0;
            const anchor = cm.AnchorKey ?? '';
            const bangIdx = anchor.indexOf('!');
            if (bangIdx > 0) {
                const sheetName = anchor.slice(0, bangIdx).replace(/^'|'$/g, '').trim().toLowerCase();
                const found = sheets.findIndex((s) => s.Name.toLowerCase() === sheetName);
                if (found >= 0) targetIdx = found;
            }
            const bucket = map.get(targetIdx) ?? [];
            bucket.push(cm);
            map.set(targetIdx, bucket);
        }
        return map;
    }

    private extractCellRef(anchorKey?: string): string {
        if (!anchorKey) return 'A1';
        const afterBang = anchorKey.includes('!') ? anchorKey.split('!').slice(1).join('!') : anchorKey;
        const firstCell = afterBang.split(':')[0]?.trim().toUpperCase() ?? '';
        return /^[A-Z]+[0-9]+$/.test(firstCell) ? firstCell : 'A1';
    }

    private resolveSheetInfo(entries: Map<string, Uint8Array>): Array<{ Name: string; Path: string }> {
        const wbXml = this.readText(entries, 'xl/workbook.xml');
        const wbRels = ParseOfficeRelationshipsXml(this.readText(entries, 'xl/_rels/workbook.xml.rels'));
        const pathByRel = new Map<string, string>();
        for (const rel of wbRels) {
            const target = ResolveOfficeRelTarget('xl', rel.Target);
            if (target) pathByRel.set(rel.Id, target);
        }
        const sheets: Array<{ Name: string; Path: string }> = [];
        for (const tag of this.extractAllFullTags(wbXml, 'sheet')) {
            const name = DecodeOfficeXml(ReadOfficeXmlAttr(tag, 'name') || '');
            const rId = ReadOfficeXmlAttr(tag, 'r:id') || ReadOfficeXmlAttr(tag, 'id');
            const path = pathByRel.get(rId);
            if (path && entries.has(path)) {
                sheets.push({ Name: name || `Sheet ${sheets.length + 1}`, Path: path });
            }
        }
        return sheets;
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

    private stripTags(xml: string): string {
        return StripXmlTagsLinear(xml);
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

    private extractTagInner(xml: string, tagName: string): string | null {
        const start = this.findNextOpenTag(xml, tagName, 0);
        if (start < 0) return null;
        const end = this.findMatchingCloseTag(xml, tagName, start);
        if (end < 0) return null;
        const full = xml.slice(start, end);
        const gt = full.indexOf('>');
        if (gt < 0 || full[gt - 1] === '/') return '';
        const closeIdx = full.lastIndexOf(`</${tagName}>`);
        return closeIdx > gt ? full.slice(gt + 1, closeIdx) : '';
    }

    private extractAllFullTags(xml: string, tagName: string): string[] {
        const tags: string[] = [];
        let cursor = 0;
        while (cursor < xml.length) {
            const start = this.findNextOpenTag(xml, tagName, cursor);
            if (start < 0) break;
            const end = this.findMatchingCloseTag(xml, tagName, start);
            if (end < 0) break;
            tags.push(xml.slice(start, end));
            cursor = end;
        }
        return tags;
    }
}

let defaultXlsxCommentSyncAdapter: XlsxCommentSyncAdapter | null = null;

/** Returns a shared L0 {@link XlsxCommentSyncAdapter} instance for pure L0 callers. */
export function GetDefaultXlsxCommentSyncAdapter(): XlsxCommentSyncAdapter {
    if (!defaultXlsxCommentSyncAdapter) {
        defaultXlsxCommentSyncAdapter = new XlsxCommentSyncAdapter();
    }
    return defaultXlsxCommentSyncAdapter;
}
