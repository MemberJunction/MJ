import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import { ParsePresentation, ParseSpreadsheet, ParseWord, SheetsToText } from '../index.js';

describe('rendering sheets as text', () => {
    it('joins cells with tabs and rows with newlines', () => {
        const text = SheetsToText([{ Name: 'Q1', Rows: [['Region', 'Revenue'], ['North', 1000]] }]);
        expect(text).toBe('Region\tRevenue\nNorth\t1000');
    });

    it('drops empty cells and omits empty rows, so a sparse sheet is not a wall of tabs', () => {
        const text = SheetsToText([{ Name: 'Q1', Rows: [['a', null, 'b'], [null, null], ['c']] }]);
        expect(text).toBe('a\tb\nc');
    });

    it('reads a formula cell as its computed result', () => {
        const text = SheetsToText([{ Name: 'Q1', Rows: [[{ formula: 'A1+B1', result: 42 }]] }]);
        expect(text).toBe('42');
    });

    it('flattens rich text into its runs', () => {
        const text = SheetsToText([{ Name: 'Q1', Rows: [[{ richText: [{ text: 'bold' }, { text: ' plain' }] }]] }]);
        expect(text).toBe('bold plain');
    });

    it('separates sheets by a blank line, and skips ones with nothing in them', () => {
        const text = SheetsToText([
            { Name: 'Q1', Rows: [['a']] },
            { Name: 'Empty', Rows: [] },
            { Name: 'Q2', Rows: [['b']] },
        ]);
        expect(text).toBe('a\n\nb');
    });
});

describe('parsing a real workbook', () => {
    // The regression this guards: under native ESM a dynamic import of CommonJS exceljs had no named
    // Workbook, so every .xlsx threw "Workbook is not a constructor" — in Get File Content too.
    it('reads every worksheet of an .xlsx, by name and in order', async () => {
        const workbook = new ExcelJS.Workbook();
        workbook.addWorksheet('Q1').addRows([['Region', 'Revenue'], ['North', 1000]]);
        workbook.addWorksheet('Q2').addRow(['South', 2000]);
        const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());

        const sheets = await ParseSpreadsheet(bytes);

        expect(sheets.map((s) => s.Name)).toEqual(['Q1', 'Q2']);
        expect(SheetsToText(sheets)).toBe('Region\tRevenue\nNorth\t1000\n\nSouth\t2000');
    });
});

/** Builds a minimal valid uncompressed/deflated ZIP archive in memory for `.pptx` unit tests. */
function buildZip(entries: Array<{ Name: string; Content: string }>): Uint8Array {
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.Name, 'utf8');
        const rawBuf = Buffer.from(entry.Content, 'utf8');
        const deflated = deflateRawSync(rawBuf);

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(8, 8); // deflate
        localHeader.writeUInt32LE(deflated.length, 18);
        localHeader.writeUInt32LE(rawBuf.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);

        localParts.push(localHeader, nameBuf, deflated);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(8, 10);
        centralHeader.writeUInt32LE(deflated.length, 20);
        centralHeader.writeUInt32LE(rawBuf.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + deflated.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);

    return new Uint8Array(Buffer.concat([...localParts, centralBuf, eocd]));
}

/** Builds a minimal valid OLE2 / Compound File Binary container with named regular streams (>= 4096 bytes each). */
function buildOle2Container(streams: Array<{ Name: string; Data: Buffer }>): Uint8Array {
    const sectorSize = 512;
    const header = Buffer.alloc(sectorSize, 0);
    // OLE2 magic signature
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
    header.writeUInt16LE(0x003e, 24); // minor version
    header.writeUInt16LE(0x0003, 26); // major version 3 (512-byte sectors)
    header.writeUInt16LE(0xfffe, 28); // little-endian BOM
    header.writeUInt16LE(9, 30); // sectorShift = 9 (512)
    header.writeUInt16LE(6, 32); // miniSectorShift = 6 (64)
    header.writeUInt32LE(1, 44); // FAT sector count = 1
    header.writeUInt32LE(1, 48); // first directory sector = 1
    header.writeUInt32LE(0, 56); // miniStreamCutoff = 0 so all test streams use regular FAT sectors
    header.writeUInt32LE(0xfffffffe, 60); // no miniFAT
    header.writeUInt32LE(0, 64);
    header.writeUInt32LE(0xfffffffe, 68); // no DIFAT
    header.writeUInt32LE(0, 72);
    header.fill(0xff, 76, 512);
    header.writeUInt32LE(0, 76); // DIFAT[0] = sector 0 (FAT)

    // Sector 0 = FAT, Sector 1 = Directory, Sector 2+ = stream data
    const fat = Buffer.alloc(sectorSize, 0xff);
    fat.writeUInt32LE(0xfffffffd, 0); // sector 0 = FATSECT
    fat.writeUInt32LE(0xfffffffe, 4); // sector 1 = ENDOFCHAIN (directory)

    const dir = Buffer.alloc(sectorSize, 0);
    const writeDirEntry = (index: number, name: string, type: number, startSec: number, size: number) => {
        const off = index * 128;
        const nameUtf16 = Buffer.from(`${name}\0`, 'utf16le');
        nameUtf16.copy(dir, off);
        dir.writeUInt16LE(nameUtf16.length, off + 64);
        dir[off + 66] = type;
        dir[off + 67] = 1; // black
        dir.writeUInt32LE(0xffffffff, off + 68);
        dir.writeUInt32LE(0xffffffff, off + 72);
        dir.writeUInt32LE(0xffffffff, off + 76);
        dir.writeUInt32LE(startSec, off + 116);
        dir.writeUInt32LE(size, off + 120);
    };
    writeDirEntry(0, 'Root Entry', 5, 0xfffffffe, 0);

    const dataSectors: Buffer[] = [];
    let nextSector = 2;
    streams.forEach((stream, idx) => {
        // Pad to >= 4096 bytes so it uses regular FAT sectors rather than miniFAT
        const paddedLen = Math.max(4096, Math.ceil(stream.Data.length / sectorSize) * sectorSize);
        const padded = Buffer.alloc(paddedLen, 0);
        stream.Data.copy(padded, 0);
        const sectorCount = paddedLen / sectorSize;
        const startSector = nextSector;
        for (let s = 0; s < sectorCount; s++) {
            const secIdx = startSector + s;
            fat.writeUInt32LE(s + 1 < sectorCount ? secIdx + 1 : 0xfffffffe, secIdx * 4);
            dataSectors.push(padded.subarray(s * sectorSize, (s + 1) * sectorSize));
        }
        nextSector += sectorCount;
        writeDirEntry(idx + 1, stream.Name, 2, startSector, stream.Data.length);
    });

    return new Uint8Array(Buffer.concat([header, fat, dir, ...dataSectors]));
}

describe('parsing presentations (.pptx and legacy .ppt)', () => {
    it('extracts slides in numeric order and appends speaker notes from a .pptx', async () => {
        const bytes = buildZip([
            {
                Name: 'ppt/slides/slide10.xml',
                Content: '<p:sld><a:p><a:r><a:t>Slide Ten</a:t></a:r></a:p></p:sld>',
            },
            {
                Name: 'ppt/slides/slide2.xml',
                Content: '<p:sld><a:p><a:r><a:t>Slide &amp; Two</a:t></a:r></a:p></p:sld>',
            },
            {
                Name: 'ppt/slides/slide1.xml',
                Content: '<p:sld><a:p><a:r><a:t>Intro Slide</a:t></a:r></a:p></p:sld>',
            },
            {
                Name: 'ppt/notesSlides/notesSlide1.xml',
                Content: '<p:notes><a:p><a:r><a:t>Speaker note for slide one</a:t></a:r></a:p></p:notes>',
            },
        ]);

        const parsed = await ParsePresentation(bytes);
        const idx1 = parsed.Text.indexOf('Intro Slide');
        const idx2 = parsed.Text.indexOf('Slide & Two');
        const idx10 = parsed.Text.indexOf('Slide Ten');
        expect(idx1).toBeGreaterThanOrEqual(0);
        expect(idx2).toBeGreaterThan(idx1);
        expect(idx10).toBeGreaterThan(idx2);
        expect(parsed.Text).toContain('Speaker note for slide one');
    });

    it('uses slide .rels links to pair reordered slides with their true notesSlide', async () => {
        const bytes = buildZip([
            {
                Name: 'ppt/slides/slide1.xml',
                Content: '<p:sld><a:p><a:r><a:t>Reordered Slide One</a:t></a:r></a:p></p:sld>',
            },
            {
                Name: 'ppt/slides/_rels/slide1.xml.rels',
                Content: '<Relationships><Relationship Target="../notesSlides/notesSlide7.xml"/></Relationships>',
            },
            {
                Name: 'ppt/notesSlides/notesSlide7.xml',
                Content: '<p:notes><a:p><a:r><a:t>True Note Seven</a:t></a:r></a:p></p:notes>',
            },
        ]);
        const parsed = await ParsePresentation(bytes);
        expect(parsed.Text).toContain('Reordered Slide One');
        expect(parsed.Text).toContain('True Note Seven');
    });

    it('extracts TextCharsAtom and TextBytesAtom text from a binary OLE2 .ppt', async () => {
        const utf16Text = Buffer.from('Quarterly Deck Title', 'utf16le');
        const rec1 = Buffer.alloc(8 + utf16Text.length);
        rec1.writeUInt16LE(0x0000, 0);
        rec1.writeUInt16LE(0x0fa0, 2); // TextCharsAtom
        rec1.writeUInt32LE(utf16Text.length, 4);
        utf16Text.copy(rec1, 8);

        const latin1Text = Buffer.from('Key Metrics Slide', 'latin1');
        const rec2 = Buffer.alloc(8 + latin1Text.length);
        rec2.writeUInt16LE(0x0000, 0);
        rec2.writeUInt16LE(0x0fa8, 2); // TextBytesAtom
        rec2.writeUInt32LE(latin1Text.length, 4);
        latin1Text.copy(rec2, 8);

        const ole = buildOle2Container([{ Name: 'PowerPoint Document', Data: Buffer.concat([rec1, rec2]) }]);
        const parsed = await ParsePresentation(ole);
        expect(parsed.Text).toContain('Quarterly Deck Title');
        expect(parsed.Text).toContain('Key Metrics Slide');
    });
});

describe('parsing legacy binary .doc Word documents', () => {
    it('extracts text from an OLE2 .doc via FIB + PlcPcd piece table', async () => {
        const text = 'Legacy Word Document\rSecond paragraph.';
        const textBuf = Buffer.from(text, 'latin1');
        const wordDoc = Buffer.alloc(0x300, 0);
        wordDoc.writeUInt16LE(0xa5ec, 0); // wIdent
        wordDoc.writeUInt16LE(0x0200, 10); // flags: bit 9 = fWhichTblStm (1Table)
        wordDoc.writeUInt32LE(text.length, 0x004c); // ccpText
        // Place compressed text at byte offset 0x200 inside WordDocument
        textBuf.copy(wordDoc, 0x200);

        // Build Clx (type 0x02 Pcdt) inside 1Table: 1 piece covering CP [0, text.length]
        const clx = Buffer.alloc(1 + 4 + 8 + 8);
        clx[0] = 0x02;
        clx.writeUInt32LE(16, 1); // lcb = 2*4 CPs + 1*8 PCD = 16
        clx.writeUInt32LE(0, 5); // cp[0] = 0
        clx.writeUInt32LE(text.length, 9); // cp[1] = len
        // PCD: 2 bytes flags, 4 bytes fc (bit 30 set for compressed CP1252, fcValue = offset*2), 2 bytes prm
        const fcCompressed = (0x200 * 2) | 0x40000000;
        clx.writeUInt32LE(fcCompressed >>> 0, 15);

        wordDoc.writeUInt32LE(0, 0x01a2); // fcClx = 0
        wordDoc.writeUInt32LE(clx.length, 0x01a6); // lcbClx

        const ole = buildOle2Container([
            { Name: 'WordDocument', Data: wordDoc },
            { Name: '1Table', Data: clx },
        ]);
        const parsed = await ParseWord(ole);
        expect(parsed.Text).toBe('Legacy Word Document\nSecond paragraph.');
    });

    it('hardens OLE2/CFB against FAT cycles, invalid sectorShift, and supports CFB v4 (4096-byte sectors)', async () => {
        // 1. FAT cycle must terminate without OOM / infinite loop
        const cycleOle = Buffer.from(buildOle2Container([{ Name: 'PowerPoint Document', Data: Buffer.alloc(16) }]));
        // Sector 0 (offset 512) is FAT; make sector 2 point back to sector 2 (self-cycle)
        cycleOle.writeUInt32LE(2, 512 + 2 * 4);
        await expect(ParsePresentation(new Uint8Array(cycleOle))).resolves.toEqual({ Text: '' });

        // 2. Invalid sectorShift (e.g. 25) must throw cleanly
        const badShift = Buffer.from(buildOle2Container([{ Name: 'PowerPoint Document', Data: Buffer.alloc(16) }]));
        badShift.writeUInt16LE(25, 30);
        await expect(ParsePresentation(new Uint8Array(badShift))).rejects.toThrow(/Invalid OLE2 sector shift/);

        // 3. CFB v4 (majorVersion = 4, sectorShift = 12, 4096-byte sectors)
        const sectorSize = 4096;
        const header = Buffer.alloc(sectorSize, 0);
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
        header.writeUInt16LE(0x003e, 24);
        header.writeUInt16LE(0x0004, 26); // major version 4
        header.writeUInt16LE(0xfffe, 28);
        header.writeUInt16LE(12, 30); // sectorShift = 12 (4096)
        header.writeUInt16LE(6, 32); // miniShift = 6 (64)
        header.writeUInt32LE(1, 44); // FAT sector count
        header.writeUInt32LE(1, 48); // first directory sector = 1
        header.writeUInt32LE(0, 56); // miniStreamCutoff = 0
        header.writeUInt32LE(0xfffffffe, 60);
        header.writeUInt32LE(0xfffffffe, 68);
        header.fill(0xff, 76, 512);
        header.writeUInt32LE(0, 76); // DIFAT[0] = sector 0

        const fat = Buffer.alloc(sectorSize, 0xff);
        fat.writeUInt32LE(0xfffffffd, 0);
        fat.writeUInt32LE(0xfffffffe, 4);
        fat.writeUInt32LE(0xfffffffe, 8); // sector 2 = PowerPoint Document

        const dir = Buffer.alloc(sectorSize, 0);
        const writeDir = (index: number, name: string, type: number, startSec: number, size: number) => {
            const off = index * 128;
            const buf = Buffer.from(`${name}\0`, 'utf16le');
            buf.copy(dir, off);
            dir.writeUInt16LE(buf.length, off + 64);
            dir[off + 66] = type;
            dir[off + 67] = 1;
            dir.writeUInt32LE(startSec, off + 116);
            dir.writeUInt32LE(size, off + 120);
        };
        writeDir(0, 'Root Entry', 5, 0xfffffffe, 0);

        const textBuf = Buffer.from('V4 Presentation Text', 'utf16le');
        const rec = Buffer.alloc(8 + textBuf.length);
        rec.writeUInt16LE(0x0000, 0);
        rec.writeUInt16LE(0x0fa0, 2); // TextCharsAtom
        rec.writeUInt32LE(textBuf.length, 4);
        textBuf.copy(rec, 8);
        const streamSector = Buffer.alloc(sectorSize, 0);
        rec.copy(streamSector, 0);
        writeDir(1, 'PowerPoint Document', 2, 2, rec.length);

        const v4Ole = new Uint8Array(Buffer.concat([header, fat, dir, streamSector]));
        const v4Parsed = await ParsePresentation(v4Ole);
        expect(v4Parsed.Text).toContain('V4 Presentation Text');
    });

    it('handles .pptx presentation.xml slide ordering, pre-inflate media skipping, self-closing XML tags, and single-pass entities', async () => {
        // 25 MiB of compressible zeros inside ppt/media/huge.bin must be skipped BEFORE inflating
        const hugeMediaContent = '0'.repeat(25 * 1024 * 1024);
        const bytes = buildZip([
            { Name: 'ppt/media/huge.bin', Content: hugeMediaContent },
            {
                Name: 'ppt/presentation.xml',
                Content: '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>',
            },
            {
                Name: 'ppt/_rels/presentation.xml.rels',
                Content:
                    '<Relationships>' +
                    '<Relationship Id="rId1" Target="slides/slide1.xml"/>' +
                    '<Relationship Id="rId2" Target="slides/slide2.xml"/>' +
                    '</Relationships>',
            },
            {
                Name: 'ppt/slides/slide1.xml',
                Content: '<p:sld><a:p><a:r><a:t/></a:r><a:r><a:t>Second in deck &#38;lt;literal&#38;gt; &#99999999;</a:t></a:r></a:p></p:sld>',
            },
            {
                Name: 'ppt/slides/slide2.xml',
                Content: '<p:sld><a:p/><a:p><a:r><a:t>First in deck</a:t></a:r></a:p></p:sld>',
            },
        ]);

        const parsed = await ParsePresentation(bytes);
        const idxFirst = parsed.Text.indexOf('First in deck');
        const idxSecond = parsed.Text.indexOf('Second in deck');
        expect(idxFirst).toBeGreaterThanOrEqual(0);
        expect(idxSecond).toBeGreaterThan(idxFirst);
        // Single-pass entity decoding: &#38;lt; becomes &lt;, NOT <
        expect(parsed.Text).toContain('&lt;literal&gt;');
        expect(parsed.Text).not.toContain('<literal>');
    });

    it('caps deeply nested PPT containers and decodes Windows-1252 TextBytesAtom', async () => {
        // 80 nested containers wrapping a TextBytesAtom with Windows-1252 smart quotes (0x93/0x94) and Euro (0x80)
        const cp1252 = Buffer.from([0x93, 0x48, 0x69, 0x94, 0x20, 0x80, 0x35]); // “Hi” €5
        const textRec = Buffer.alloc(8 + cp1252.length);
        textRec.writeUInt16LE(0x0000, 0);
        textRec.writeUInt16LE(0x0fa8, 2); // TextBytesAtom
        textRec.writeUInt32LE(cp1252.length, 4);
        cp1252.copy(textRec, 8);

        // First test shallow Windows-1252 decoding
        const shallowOle = buildOle2Container([{ Name: 'PowerPoint Document', Data: textRec }]);
        const shallowParsed = await ParsePresentation(shallowOle);
        expect(shallowParsed.Text).toContain('\u201CHi\u201D \u20AC5');

        // Next wrap in 80 nested container headers (version nibble 0x0f) -> must not stack-overflow
        let nested: Buffer = textRec;
        for (let i = 0; i < 80; i++) {
            const container = Buffer.alloc(8 + nested.length);
            container.writeUInt16LE(0x000f, 0); // container record
            container.writeUInt16LE(0x03e8, 2);
            container.writeUInt32LE(nested.length, 4);
            nested.copy(container, 8);
            nested = container;
        }
        const deepOle = buildOle2Container([{ Name: 'PowerPoint Document', Data: nested }]);
        await expect(ParsePresentation(deepOle)).resolves.toEqual({ Text: '' });
    });
});
