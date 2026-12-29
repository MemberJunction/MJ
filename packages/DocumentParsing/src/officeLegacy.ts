/**
 * @fileoverview Zero-dependency parsers for Office presentations (`.pptx`, `.ppt`) and legacy
 * binary Word documents (`.doc`). Uses Node's built-in `node:zlib` for OOXML `.pptx` ZIP entries
 * and a minimal OLE2 Compound File Binary (CFB) reader for legacy `.doc` (Word 97-2003 piece
 * table) and `.ppt` (`TextCharsAtom` / `TextBytesAtom` records).
 *
 * @module @memberjunction/document-parsing
 */

import { inflateRawSync } from 'node:zlib';

const OLE2_HEADER_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const; // Standard Microsoft CFB v3/v4 8-byte signature
const ZIP_EOCD_SIGNATURE = 0x06054b50; // PK\x05\x06 End of Central Directory signature
const ZIP_CD_SIGNATURE = 0x02014b50; // PK\x01\x02 Central Directory File Header signature
const ZIP_LOCAL_SIGNATURE = 0x04034b50; // PK\x03\x04 Local File Header signature
const ZIP_MAX_EOCD_SEARCH = 65_557; // 22-byte EOCD minimum + 65535-byte max ZIP comment length
const MAX_PPTX_ENTRY_BYTES = 20 * 1024 * 1024; // 20 MiB per-entry inflate ceiling to prevent ZIP-bomb OOM
const DOC_FIB_CCP_TEXT_OFFSET = 0x004c; // Offset of ccpText (main document character count) in Word 97-2003 FIB
const DOC_FIB_ENCRYPTED_FLAG = 0x0100; // Bit 8 of Word FIB flags word: 1 = file is encrypted/obfuscated
const WINDOWS_1252_DECODER = new TextDecoder('windows-1252', { fatal: false });
const CFB_ENDOFCHAIN = 0xfffffffe; // CFB FAT sentinel marking the final sector of a chain
const CFB_FREESECT = 0xffffffff; // CFB FAT sentinel marking an unallocated sector
const CFB_DIR_ENTRY_SIZE = 128; // Fixed 128-byte size of each OLE2 directory entry
const CFB_HEADER_SIZE = 512; // Standard OLE2 header size before sector 0
const CFB_DIFAT_IN_HEADER = 109; // Number of FAT sector indices stored inline in the OLE2 header
const CFB_V3_SECTOR_SHIFT = 9; // MS-CFB v3 sector shift (512-byte sectors)
const CFB_V4_SECTOR_SHIFT = 12; // MS-CFB v4 sector shift (4096-byte sectors)
const CFB_MINI_SECTOR_SHIFT = 6; // MS-CFB standard mini-sector shift (64-byte mini-sectors)
const MAX_CFB_STREAM_BYTES = 64 * 1024 * 1024; // 64 MiB cap on any reconstructed CFB stream to prevent malformed-file OOM
const PPT_MAX_CONTAINER_DEPTH = 64; // Recursion guard against maliciously nested PowerPoint container records
const UNICODE_MAX_CODE_POINT = 0x10ffff; // Maximum valid Unicode scalar value accepted by String.fromCodePoint
const DOC_FIB_FLAGS_OFFSET = 0x000a; // Offset of Word FIB base flags word (bit 9 = fWhichTblStm)
const DOC_FIB_FC_CLX_OFFSET = 0x01a2; // Offset of fcClx in Word 97-2003 FibRgFcLcb97
const DOC_FIB_LCB_CLX_OFFSET = 0x01a6; // Offset of lcbClx in Word 97-2003 FibRgFcLcb97
const DOC_PCD_SIZE = 8; // Size of one Word Piece Descriptor (PCD) in bytes
const DOC_COMPRESSED_FC_FLAG = 0x40000000; // Bit 30 of PCD.fc: 1 = 8-bit ANSI at fc/2, 0 = UTF-16LE at fc
const PPT_CONTAINER_VERSION = 0x0f; // Low nibble 0x0F marks a PowerPoint container record
const PPT_TEXT_CHARS_ATOM = 0x0fa0; // PowerPoint UTF-16LE TextCharsAtom record type
const PPT_TEXT_BYTES_ATOM = 0x0fa8; // PowerPoint 8-bit Latin-1 TextBytesAtom record type
const PPT_RECORD_HEADER_SIZE = 8; // 8-byte PowerPoint binary record header (verInst + type + len)

interface CfbReader {
    Bytes: Buffer;
    SectorSize: number;
    MiniSectorSize: number;
    MiniCutoff: number;
    Fat: number[];
    MiniFat: number[];
    MiniStream: Buffer;
    Entries: Map<string, CfbDirEntry>;
}

interface CfbDirEntry {
    Name: string;
    ObjectType: number;
    StartSector: number;
    StreamSize: number;
}

/** True when `bytes` begins with the 8-byte OLE2 Compound File Binary signature (`.doc` / `.ppt`). */
export function IsOle2Document(bytes: Uint8Array | Buffer): boolean {
    if (bytes.byteLength < OLE2_HEADER_MAGIC.length) {
        return false;
    }
    return OLE2_HEADER_MAGIC.every((b, i) => bytes[i] === b);
}

/** Extract text (and slide count) from a `.pptx` OOXML archive or a legacy binary `.ppt` file. */
export function ParsePresentationBytes(bytes: Buffer): { Text: string; Pages: number } {
    if (IsOle2Document(bytes)) {
        return parseLegacyPpt(bytes);
    }
    return parsePptxZip(bytes);
}

/** Extract body text from a legacy binary Word 97-2003 (`.doc`) OLE2 document. */
export function ParseLegacyDocBytes(bytes: Buffer): string {
    const cfb = openCfb(bytes);
    const wordDoc = readCfbStream(cfb, 'WordDocument');
    if (!wordDoc || wordDoc.length < DOC_FIB_LCB_CLX_OFFSET + 4) {
        return '';
    }
    const flags = wordDoc.readUInt16LE(DOC_FIB_FLAGS_OFFSET);
    if ((flags & DOC_FIB_ENCRYPTED_FLAG) !== 0) {
        return '';
    }
    const tableName = (flags & 0x0200) !== 0 ? '1Table' : '0Table';
    const tableStream = readCfbStream(cfb, tableName);
    const fcClx = wordDoc.readUInt32LE(DOC_FIB_FC_CLX_OFFSET);
    const lcbClx = wordDoc.readUInt32LE(DOC_FIB_LCB_CLX_OFFSET);
    if (!tableStream || lcbClx === 0 || fcClx + lcbClx > tableStream.length) {
        return '';
    }
    const ccpText = wordDoc.readUInt32LE(DOC_FIB_CCP_TEXT_OFFSET);
    const pieces = readDocPieceTable(tableStream.subarray(fcClx, fcClx + lcbClx), wordDoc, ccpText);
    return cleanWordText(pieces);
}

// ── PPTX (OOXML ZIP) ──────────────────────────────────────────────────────────

function parsePptxZip(bytes: Buffer): { Text: string; Pages: number } {
    // Filter entry names before inflating so large embedded media/images never blow memory or trip MAX_PPTX_ENTRY_BYTES.
    const entries = readZipEntries(bytes, isRelevantPptxEntry);
    const slides = resolveOrderedSlides(entries);
    const notesByIndex = new Map(
        collectNumberedEntries(entries, /^ppt\/notesSlides\/notesSlide(\d+)\.xml$/i).map((n) => [n.Index, n.Xml]),
    );
    const slideTexts: string[] = [];

    for (const slide of slides) {
        const body = extractOoxmlText(slide.Xml);
        // Prefer the slide's explicit .rels link to its notesSlide (handles reordered/deleted slides), falling back to index.
        const noteXml = resolveLinkedNotesXml(entries, slide.Path, slide.Index) ?? notesByIndex.get(slide.Index);
        const noteText = noteXml ? extractOoxmlText(noteXml) : '';
        const combined = [body, noteText].filter((s) => s.length > 0).join('\n');
        if (combined.length > 0) {
            slideTexts.push(combined);
        }
    }
    return { Text: slideTexts.join('\n\n').trim(), Pages: slides.length };
}

function isRelevantPptxEntry(name: string): boolean {
    const lower = name.toLowerCase();
    return (
        lower === 'ppt/presentation.xml' ||
        lower === 'ppt/_rels/presentation.xml.rels' ||
        /^ppt\/slides\/slide\d+\.xml$/.test(lower) ||
        /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(lower) ||
        /^ppt\/notesslides\/notesslide\d+\.xml$/.test(lower)
    );
}

/**
 * Resolves PPTX slides in true presentation order via `ppt/presentation.xml` `<p:sldIdLst>` +
 * `ppt/_rels/presentation.xml.rels`, falling back to numeric `slideN.xml` order when absent.
 */
function resolveOrderedSlides(entries: ReadonlyMap<string, Buffer>): Array<{ Index: number; Path: string; Xml: string }> {
    const numbered = collectNumberedEntries(entries, /^ppt\/slides\/slide(\d+)\.xml$/i);
    const byPath = new Map(numbered.map((s) => [s.Path.toLowerCase(), s]));
    const presBuf = getZipEntryCaseInsensitive(entries, 'ppt/presentation.xml');
    const relsBuf = getZipEntryCaseInsensitive(entries, 'ppt/_rels/presentation.xml.rels');
    if (!presBuf || !relsBuf) {
        return numbered;
    }
    const relTargets = parseRelationships(relsBuf.toString('utf8'));
    const presXml = presBuf.toString('utf8');
    const ordered: Array<{ Index: number; Path: string; Xml: string }> = [];
    const seen = new Set<string>();
    const sldIdRegex = /<p:sldId\b[^>]*\br:id="([^"]+)"/gi;
    let m: RegExpExecArray | null;
    while ((m = sldIdRegex.exec(presXml)) !== null) {
        const target = relTargets.get(m[1]);
        if (!target) {
            continue;
        }
        const normalized = normalizePptTarget(target).toLowerCase();
        const slide = byPath.get(normalized);
        if (slide && !seen.has(normalized)) {
            seen.add(normalized);
            ordered.push(slide);
        }
    }
    // Append any unreferenced slides in numeric order so nothing is silently dropped.
    for (const slide of numbered) {
        const key = slide.Path.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            ordered.push(slide);
        }
    }
    return ordered.length > 0 ? ordered : numbered;
}

function getZipEntryCaseInsensitive(entries: ReadonlyMap<string, Buffer>, targetPath: string): Buffer | undefined {
    const direct = entries.get(targetPath);
    if (direct) {
        return direct;
    }
    const lower = targetPath.toLowerCase();
    for (const [name, data] of entries) {
        if (name.toLowerCase() === lower) {
            return data;
        }
    }
    return undefined;
}

function parseRelationships(relsXml: string): Map<string, string> {
    const map = new Map<string, string>();
    const relRegex = /<Relationship\b([^>]*)\/?>/gi;
    let m: RegExpExecArray | null;
    while ((m = relRegex.exec(relsXml)) !== null) {
        const attrs = m[1];
        const idMatch = /\bId="([^"]+)"/i.exec(attrs);
        const targetMatch = /\bTarget="([^"]+)"/i.exec(attrs);
        if (idMatch && targetMatch) {
            map.set(idMatch[1], targetMatch[1]);
        }
    }
    return map;
}

function normalizePptTarget(target: string): string {
    const clean = target.replace(/^\/+/, '');
    if (clean.startsWith('../')) {
        return `ppt/${clean.slice(3)}`;
    }
    return clean.toLowerCase().startsWith('ppt/') ? clean : `ppt/${clean}`;
}

function resolveLinkedNotesXml(entries: ReadonlyMap<string, Buffer>, slidePath: string, slideIndex: number): string | undefined {
    const slideBase = slidePath.slice(slidePath.lastIndexOf('/') + 1) || `slide${slideIndex}.xml`;
    const relsBuf = getZipEntryCaseInsensitive(entries, `ppt/slides/_rels/${slideBase}.rels`);
    if (!relsBuf) {
        return undefined;
    }
    const relsXml = relsBuf.toString('utf8');
    const match = /Target="([^"]*notesSlides\/notesSlide\d+\.xml)"/i.exec(relsXml);
    if (!match) {
        return undefined;
    }
    const normalized = normalizePptTarget(match[1]);
    const noteBuf = getZipEntryCaseInsensitive(entries, normalized);
    return noteBuf ? noteBuf.toString('utf8') : undefined;
}

function collectNumberedEntries(
    entries: ReadonlyMap<string, Buffer>,
    pattern: RegExp,
): Array<{ Index: number; Path: string; Xml: string }> {
    const matched: Array<{ Index: number; Path: string; Xml: string }> = [];
    for (const [name, data] of entries) {
        const m = pattern.exec(name);
        if (m) {
            matched.push({ Index: Number(m[1]), Path: name, Xml: data.toString('utf8') });
        }
    }
    return matched.sort((a, b) => a.Index - b.Index);
}

/** Linear-time OOXML `<a:p>` / `<a:t>` text extractor that safely skips self-closing `<a:t/>` / `<a:p/>` tags. */
function extractOoxmlText(xml: string): string {
    const paragraphs: string[] = [];
    for (const paraBody of scanOoxmlElements(xml, 'a:p')) {
        const runs: string[] = [];
        for (const textBody of scanOoxmlElements(paraBody, 'a:t')) {
            runs.push(decodeBasicXmlEntities(textBody));
        }
        const line = runs.join('').trim();
        if (line.length > 0) {
            paragraphs.push(line);
        }
    }
    return paragraphs.join('\n');
}

function scanOoxmlElements(xml: string, tagName: string): string[] {
    const out: string[] = [];
    const openNeedle = `<${tagName}`;
    const closeNeedle = `</${tagName}>`;
    let cursor = 0;
    while (cursor < xml.length) {
        const openStart = xml.indexOf(openNeedle, cursor);
        if (openStart < 0) {
            break;
        }
        const boundary = xml[openStart + openNeedle.length];
        if (boundary !== '>' && boundary !== '/' && boundary !== ' ' && boundary !== '\t' && boundary !== '\n' && boundary !== '\r') {
            cursor = openStart + openNeedle.length;
            continue;
        }
        const openEnd = xml.indexOf('>', openStart + openNeedle.length);
        if (openEnd < 0) {
            break;
        }
        // Self-closing tag (e.g. `<a:t/>` or `<a:t xml:space="preserve"/>`): skip without scanning ahead to a later closing tag.
        if (xml[openEnd - 1] === '/') {
            cursor = openEnd + 1;
            continue;
        }
        const closeStart = xml.indexOf(closeNeedle, openEnd + 1);
        if (closeStart < 0) {
            break;
        }
        out.push(xml.slice(openEnd + 1, closeStart));
        cursor = closeStart + closeNeedle.length;
    }
    return out;
}

/** Single-pass XML entity decoder: never double-unescapes `&#38;lt;` and rejects out-of-range Unicode code points. */
function decodeBasicXmlEntities(text: string): string {
    return text.replace(
        /&(?:#x([0-9a-f]{1,8})|#(\d{1,10})|(lt|gt|quot|apos|amp));/gi,
        (match, hex?: string, dec?: string, named?: string) => {
            if (hex) {
                const cp = Number.parseInt(hex, 16);
                return cp >= 0 && cp <= UNICODE_MAX_CODE_POINT ? String.fromCodePoint(cp) : match;
            }
            if (dec) {
                const cp = Number.parseInt(dec, 10);
                return cp >= 0 && cp <= UNICODE_MAX_CODE_POINT ? String.fromCodePoint(cp) : match;
            }
            switch (named?.toLowerCase()) {
                case 'lt': return '<';
                case 'gt': return '>';
                case 'quot': return '"';
                case 'apos': return "'";
                case 'amp': return '&';
                default: return match;
            }
        },
    );
}

function readZipEntries(bytes: Buffer, includeEntry?: (name: string) => boolean): Map<string, Buffer> {
    const eocdOffset = findZipEocd(bytes);
    if (eocdOffset < 0) {
        throw new Error('Invalid PPTX archive: missing ZIP end-of-central-directory record');
    }
    const totalEntries = bytes.readUInt16LE(eocdOffset + 10);
    let offset = bytes.readUInt32LE(eocdOffset + 16);
    const out = new Map<string, Buffer>();

    for (let i = 0; i < totalEntries && offset + 46 <= bytes.length; i++) {
        if (bytes.readUInt32LE(offset) !== ZIP_CD_SIGNATURE) {
            break;
        }
        const method = bytes.readUInt16LE(offset + 10);
        const compressedSize = bytes.readUInt32LE(offset + 20);
        const nameLen = bytes.readUInt16LE(offset + 28);
        const extraLen = bytes.readUInt16LE(offset + 30);
        const commentLen = bytes.readUInt16LE(offset + 32);
        const localHeaderOffset = bytes.readUInt32LE(offset + 42);
        const name = bytes.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
        offset += 46 + nameLen + extraLen + commentLen;

        if (includeEntry && !includeEntry(name)) {
            continue;
        }
        const data = extractZipLocalData(bytes, localHeaderOffset, compressedSize, method);
        if (data) {
            out.set(name, data);
        }
    }
    return out;
}

function findZipEocd(bytes: Buffer): number {
    const start = Math.max(0, bytes.length - ZIP_MAX_EOCD_SEARCH);
    for (let i = bytes.length - 22; i >= start; i--) {
        if (bytes.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) {
            return i;
        }
    }
    return -1;
}

function extractZipLocalData(bytes: Buffer, localOffset: number, compressedSize: number, method: number): Buffer | null {
    if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== ZIP_LOCAL_SIGNATURE) {
        return null;
    }
    const nameLen = bytes.readUInt16LE(localOffset + 26);
    const extraLen = bytes.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + nameLen + extraLen;
    if (dataStart + compressedSize > bytes.length) {
        return null;
    }
    const raw = bytes.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) {
        return raw;
    }
    if (method === 8) {
        return inflateRawSync(raw, { maxOutputLength: MAX_PPTX_ENTRY_BYTES });
    }
    return null;
}

// ── Legacy PPT (OLE2 PowerPoint Document stream) ──────────────────────────────

function parseLegacyPpt(bytes: Buffer): { Text: string; Pages: number } {
    const cfb = openCfb(bytes);
    const stream = readCfbStream(cfb, 'PowerPoint Document');
    if (!stream || stream.length < PPT_RECORD_HEADER_SIZE) {
        return { Text: '', Pages: 0 };
    }
    const chunks: string[] = [];
    walkPptRecords(stream, 0, stream.length, chunks);
    // Deduplicate identical blocks that incremental PowerPoint saves can append across edit revisions.
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const rawChunk of chunks) {
        const cleaned = rawChunk.replace(/\r/g, '\n').trim();
        if (cleaned.length > 0 && !seen.has(cleaned)) {
            seen.add(cleaned);
            unique.push(cleaned);
        }
    }
    return { Text: unique.join('\n\n'), Pages: 0 };
}

function walkPptRecords(stream: Buffer, start: number, end: number, out: string[], depth = 0): void {
    if (depth > PPT_MAX_CONTAINER_DEPTH) {
        return;
    }
    let offset = start;
    while (offset + PPT_RECORD_HEADER_SIZE <= end) {
        const verInst = stream.readUInt16LE(offset);
        const recType = stream.readUInt16LE(offset + 2);
        const recLen = stream.readUInt32LE(offset + 4);
        const bodyStart = offset + PPT_RECORD_HEADER_SIZE;
        const bodyEnd = Math.min(end, bodyStart + recLen);

        if ((verInst & 0x000f) === PPT_CONTAINER_VERSION) {
            walkPptRecords(stream, bodyStart, bodyEnd, out, depth + 1);
        } else if (recType === PPT_TEXT_CHARS_ATOM && bodyEnd > bodyStart) {
            out.push(stream.subarray(bodyStart, bodyEnd).toString('utf16le'));
        } else if (recType === PPT_TEXT_BYTES_ATOM && bodyEnd > bodyStart) {
            out.push(WINDOWS_1252_DECODER.decode(stream.subarray(bodyStart, bodyEnd)));
        }
        offset = bodyEnd;
    }
}

// ── Legacy DOC piece table ────────────────────────────────────────────────────

function readDocPieceTable(clx: Buffer, wordDoc: Buffer, ccpText: number): string {
    let pos = 0;
    while (pos < clx.length && clx[pos] === 0x01) {
        if (pos + 3 > clx.length) {
            return '';
        }
        const cbGrpprl = clx.readUInt16LE(pos + 1);
        pos += 3 + cbGrpprl;
    }
    if (pos + 5 > clx.length || clx[pos] !== 0x02) {
        return '';
    }
    const lcb = clx.readUInt32LE(pos + 1);
    const pcdt = clx.subarray(pos + 5, Math.min(clx.length, pos + 5 + lcb));
    const pieceCount = Math.floor((pcdt.length - 4) / (4 + DOC_PCD_SIZE));
    if (pieceCount <= 0) {
        return '';
    }
    const pcdBase = (pieceCount + 1) * 4;
    const parts: string[] = [];

    for (let i = 0; i < pieceCount; i++) {
        const cpStart = pcdt.readUInt32LE(i * 4);
        if (ccpText > 0 && cpStart >= ccpText) {
            break; // Stop at the end of the main document story (skip headers, footnotes, macro fields)
        }
        const cpEndRaw = pcdt.readUInt32LE((i + 1) * 4);
        const cpEnd = ccpText > 0 ? Math.min(cpEndRaw, ccpText) : cpEndRaw;
        const charCount = cpEnd - cpStart;
        if (charCount <= 0) {
            continue;
        }
        const fcRaw = pcdt.readUInt32LE(pcdBase + i * DOC_PCD_SIZE + 2);
        const isCompressed = (fcRaw & DOC_COMPRESSED_FC_FLAG) !== 0;
        if (isCompressed) {
            const byteOffset = (fcRaw & ~DOC_COMPRESSED_FC_FLAG) >>> 1;
            const end = Math.min(wordDoc.length, byteOffset + charCount);
            if (byteOffset < end) {
                parts.push(WINDOWS_1252_DECODER.decode(wordDoc.subarray(byteOffset, end)));
            }
        } else {
            const end = Math.min(wordDoc.length, fcRaw + charCount * 2);
            if (fcRaw < end) {
                parts.push(wordDoc.subarray(fcRaw, end).toString('utf16le'));
            }
        }
    }
    return parts.join('');
}

/**
 * Strips binary Word field codes (`\x13` begin, `\x14` separator, `\x15` end) in linear time,
 * preserving only visible field-result text between `\x14` and `\x15` (including nested fields).
 */
function stripWordFieldCodes(raw: string): string {
    if (!raw.includes('\x13')) {
        return raw;
    }
    const out: string[] = [];
    // Stack of booleans: true = past \x14 (visible result), false = hidden field instruction
    const fieldStates: boolean[] = [];
    let hiddenDepth = 0;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === '\x13') {
            fieldStates.push(false);
            hiddenDepth++;
        } else if (ch === '\x14') {
            if (fieldStates.length > 0 && !fieldStates[fieldStates.length - 1]) {
                fieldStates[fieldStates.length - 1] = true;
                hiddenDepth--;
            }
        } else if (ch === '\x15') {
            if (fieldStates.length > 0) {
                const wasVisible = fieldStates.pop();
                if (!wasVisible) {
                    hiddenDepth--;
                }
            }
        } else if (hiddenDepth === 0) {
            out.push(ch);
        }
    }
    return out.join('');
}

function cleanWordText(raw: string): string {
    // Strip Word field codes (\x13 ... \x14 visible \x15) and non-printable Word control markers.
    return stripWordFieldCodes(raw)
        .replace(/\r/g, '\n')
        .replace(/\x07/g, '\t')
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

// ── Minimal OLE2 Compound File Binary (CFB) reader ────────────────────────────

function openCfb(bytes: Buffer): CfbReader {
    if (!IsOle2Document(bytes) || bytes.length < CFB_HEADER_SIZE) {
        throw new Error('Invalid OLE2 document header');
    }
    const sectorShift = bytes.readUInt16LE(30);
    const miniShift = bytes.readUInt16LE(32);
    if (
        (sectorShift !== CFB_V3_SECTOR_SHIFT && sectorShift !== CFB_V4_SECTOR_SHIFT) ||
        miniShift !== CFB_MINI_SECTOR_SHIFT
    ) {
        throw new Error(`Invalid OLE2 sector shift (${sectorShift}) or mini-sector shift (${miniShift})`);
    }
    const sectorSize = 1 << sectorShift;
    const miniSectorSize = 1 << miniShift;
    const dirStartSector = bytes.readUInt32LE(48);
    const miniCutoff = bytes.readUInt32LE(56);
    const miniFatStart = bytes.readUInt32LE(60);
    const difatStart = bytes.readUInt32LE(68);
    const maxChainBytes = Math.min(bytes.length, MAX_CFB_STREAM_BYTES);

    const fatSectors = collectFatSectors(bytes, sectorSize, difatStart);
    const fat = readFatTable(bytes, sectorSize, fatSectors);
    const dirBytes = readSectorChain(bytes, sectorSize, fat, dirStartSector, maxChainBytes);
    const entries = parseDirectoryEntries(dirBytes);
    const root = entries.get('root entry');
    const miniFat = miniFatStart < CFB_ENDOFCHAIN ? readUint32Table(readSectorChain(bytes, sectorSize, fat, miniFatStart, maxChainBytes)) : [];
    const miniStream = root && root.StartSector < CFB_ENDOFCHAIN
        ? readSectorChain(bytes, sectorSize, fat, root.StartSector, Math.min(root.StreamSize, maxChainBytes)).subarray(0, root.StreamSize)
        : Buffer.alloc(0);

    return { Bytes: bytes, SectorSize: sectorSize, MiniSectorSize: miniSectorSize, MiniCutoff: miniCutoff, Fat: fat, MiniFat: miniFat, MiniStream: miniStream, Entries: entries };
}

function collectFatSectors(bytes: Buffer, sectorSize: number, firstDifatSector: number): number[] {
    const sectors: number[] = [];
    for (let i = 0; i < CFB_DIFAT_IN_HEADER; i++) {
        const sect = bytes.readUInt32LE(76 + i * 4);
        if (sect < CFB_ENDOFCHAIN) {
            sectors.push(sect);
        }
    }
    let nextDifat = firstDifatSector;
    const visited = new Set<number>();
    const entriesPerSector = sectorSize / 4 - 1;
    while (nextDifat < CFB_ENDOFCHAIN && !visited.has(nextDifat)) {
        visited.add(nextDifat);
        const offset = sectorOffset(nextDifat, sectorSize);
        if (offset < 0 || offset + sectorSize > bytes.length) {
            break;
        }
        for (let i = 0; i < entriesPerSector; i++) {
            const sect = bytes.readUInt32LE(offset + i * 4);
            if (sect < CFB_ENDOFCHAIN) {
                sectors.push(sect);
            }
        }
        nextDifat = bytes.readUInt32LE(offset + entriesPerSector * 4);
    }
    return sectors;
}

function readFatTable(bytes: Buffer, sectorSize: number, fatSectors: readonly number[]): number[] {
    const fat: number[] = [];
    const perSector = sectorSize / 4;
    const seen = new Set<number>();
    for (const sect of fatSectors) {
        if (seen.has(sect)) {
            continue;
        }
        seen.add(sect);
        const offset = sectorOffset(sect, sectorSize);
        if (offset < 0 || offset + sectorSize > bytes.length) {
            continue;
        }
        for (let i = 0; i < perSector; i++) {
            fat.push(bytes.readUInt32LE(offset + i * 4));
        }
    }
    return fat;
}

function readUint32Table(buf: Buffer): number[] {
    const out: number[] = [];
    for (let i = 0; i + 4 <= buf.length; i += 4) {
        out.push(buf.readUInt32LE(i));
    }
    return out;
}

function readSectorChain(
    bytes: Buffer,
    sectorSize: number,
    fat: readonly number[],
    startSector: number,
    maxBytes: number,
): Buffer {
    const chunks: Buffer[] = [];
    const visited = new Set<number>();
    let current = startSector;
    let totalBytes = 0;
    while (current < CFB_ENDOFCHAIN && current !== CFB_FREESECT && !visited.has(current) && totalBytes < maxBytes) {
        visited.add(current);
        const offset = sectorOffset(current, sectorSize);
        if (offset < 0 || offset + sectorSize > bytes.length) {
            break;
        }
        chunks.push(bytes.subarray(offset, offset + sectorSize));
        totalBytes += sectorSize;
        current = fat[current] ?? CFB_ENDOFCHAIN;
    }
    return Buffer.concat(chunks);
}

function parseDirectoryEntries(dirBytes: Buffer): Map<string, CfbDirEntry> {
    const entries = new Map<string, CfbDirEntry>();
    for (let off = 0; off + CFB_DIR_ENTRY_SIZE <= dirBytes.length; off += CFB_DIR_ENTRY_SIZE) {
        const nameLen = dirBytes.readUInt16LE(off + 64);
        const objectType = dirBytes[off + 66];
        if (objectType === 0 || nameLen < 2 || nameLen > 64) {
            continue;
        }
        const name = dirBytes.subarray(off, off + nameLen - 2).toString('utf16le');
        const startSector = dirBytes.readUInt32LE(off + 116);
        const streamSize = dirBytes.readUInt32LE(off + 120);
        entries.set(name.toLowerCase(), { Name: name, ObjectType: objectType, StartSector: startSector, StreamSize: streamSize });
    }
    return entries;
}

function readCfbStream(cfb: CfbReader, streamName: string): Buffer | null {
    const entry = cfb.Entries.get(streamName.toLowerCase());
    if (!entry || entry.StreamSize === 0) {
        return null;
    }
    const maxBytes = Math.min(entry.StreamSize, cfb.Bytes.length, MAX_CFB_STREAM_BYTES);
    if (entry.StreamSize < cfb.MiniCutoff && entry.ObjectType !== 5) {
        const chunks: Buffer[] = [];
        const visited = new Set<number>();
        let current = entry.StartSector;
        let totalBytes = 0;
        while (current < CFB_ENDOFCHAIN && current !== CFB_FREESECT && !visited.has(current) && totalBytes < maxBytes) {
            visited.add(current);
            const offset = current * cfb.MiniSectorSize;
            if (offset < 0 || offset + cfb.MiniSectorSize > cfb.MiniStream.length) {
                break;
            }
            chunks.push(cfb.MiniStream.subarray(offset, offset + cfb.MiniSectorSize));
            totalBytes += cfb.MiniSectorSize;
            current = cfb.MiniFat[current] ?? CFB_ENDOFCHAIN;
        }
        return Buffer.concat(chunks).subarray(0, maxBytes);
    }
    return readSectorChain(cfb.Bytes, cfb.SectorSize, cfb.Fat, entry.StartSector, maxBytes).subarray(0, maxBytes);
}

/** Byte offset of CFB sector `sectorIndex`: both v3 (512B header) and v4 (4096B header) place sector 0 at `1 * sectorSize`. */
function sectorOffset(sectorIndex: number, sectorSize: number): number {
    return (sectorIndex + 1) * sectorSize;
}
