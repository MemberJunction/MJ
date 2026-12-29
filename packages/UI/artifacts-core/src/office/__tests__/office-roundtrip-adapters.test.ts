import { SaxesParser } from 'saxes';
import { describe, expect, it } from 'vitest';
import {
    BuildSafeZipArchive,
    DecodeOfficeXml,
    DecodeUtf8,
    DetectOfficeFileFormat,
    DocxOpenXmlAdapter,
    EncodeUtf8,
    EscapeOfficeXml,
    ExtractSafeZipArchive,
    NormalizeSafeArchivePath,
    OdfOpenDocumentAdapter,
    PptxPatchAdapter,
    SLIDE_DECK_THEME_PRESETS,
    SlideDeckEngine,
    SpreadsheetEngine,
    XlsxCommentSyncAdapter,
    type SlideDeckSpec,
    type WorkbookSpec,
} from '../../index.js';

function bytesEqual(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
    if (!a || !b || a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

describe('OfficeZipUtil security & format detection', () => {
    it('rejects path traversal, absolute paths, null bytes, and prototype-pollution keys', () => {
        expect(() => NormalizeSafeArchivePath('../evil.xml')).toThrow(/traversal/i);
        expect(() => NormalizeSafeArchivePath('a/../../b.xml')).toThrow(/traversal/i);
        expect(() => NormalizeSafeArchivePath('/etc/passwd')).toThrow(/Absolute/i);
        expect(() => NormalizeSafeArchivePath('C:\\windows\\system32')).toThrow(/Absolute/i);
        expect(() => NormalizeSafeArchivePath('word/\0bad.xml')).toThrow(/null byte/i);
        expect(() => NormalizeSafeArchivePath('__proto__/pollute.xml')).toThrow(/prototype/i);
        expect(() => NormalizeSafeArchivePath('folder/constructor/x.xml')).toThrow(/prototype/i);
        expect(NormalizeSafeArchivePath('word\\document.xml')).toBe('word/document.xml');
    });

    it('enforces zip-bomb entry count and uncompressed byte limits', () => {
        const archive = BuildSafeZipArchive([
            { Name: 'a.txt', Data: EncodeUtf8('hello world '.repeat(50)) },
            { Name: 'b.txt', Data: EncodeUtf8('second entry') },
            { Name: 'c.txt', Data: EncodeUtf8('third entry') },
        ]);
        expect(() => ExtractSafeZipArchive(archive, { MaxEntries: 2 })).toThrow(/entries/i);
        expect(() => ExtractSafeZipArchive(archive, { MaxSingleEntryBytes: 100 })).toThrow(/entry limit/i);
        expect(() => ExtractSafeZipArchive(archive, { MaxTotalUncompressedBytes: 200 })).toThrow(/size limit|maximum allowed/i);
    });

    it('escapes and decodes XML entities safely without corrupting control chars', () => {
        const raw = 'Tom & Jerry <"Best"> \'Friends\'\u0007';
        const escaped = EscapeOfficeXml(raw);
        expect(escaped).toBe('Tom &amp; Jerry &lt;&quot;Best&quot;&gt; &apos;Friends&apos;');
        expect(DecodeOfficeXml(escaped)).toBe('Tom & Jerry <"Best"> \'Friends\'');
        expect(DecodeOfficeXml('Line1&#10;Line2&#x21;')).toBe('Line1\nLine2!');
    });

    it('detects Office and OpenDocument formats from magic ZIP structure', () => {
        const docx = new DocxOpenXmlAdapter().ExportToDocxBytes('# Hello').Bytes;
        const odt = new OdfOpenDocumentAdapter().ExportToOdtBytes('# Hello').Bytes;
        const ods = new OdfOpenDocumentAdapter().ExportToOdsBytes({
            WorkbookID: 'wb1',
            Title: 'T',
            ActiveSheetID: 's1',
            Worksheets: [{
                SheetID: 's1', Name: 'S1', Rows: [{ RowID: 'r1', Index: 1 }], Columns: [{ ColumnID: 'c1', Index: 1, Letter: 'A' }],
                Cells: {}, FrozenRows: 0, FrozenColumns: 0, FilterSpecs: [], ValidationRules: [], ConditionalFormats: [],
                LiveTables: [], Charts: [], EmbeddedArtifacts: [],
            }],
            NamedRanges: [],
            CreatedAt: '',
            UpdatedAt: '',
        }).Bytes;
        const odp = new OdfOpenDocumentAdapter().ExportToOdpBytes({
            SchemaVersion: '1.0',
            DeckID: 'd1',
            Title: 'D',
            AspectRatio: '16:9',
            Theme: { ...SLIDE_DECK_THEME_PRESETS[0] },
            Master: { ShowSlideNumbers: true, ShowDate: false },
            Slides: [{ SlideID: 'sl1', SlideNumber: 1, Layout: 'Title', Title: 'Intro', SpeakerNotes: '', Regions: [] }],
            UpdatedAt: '',
        }).Bytes;

        expect(DetectOfficeFileFormat(docx, 'unknown.bin')).toBe('docx');
        expect(DetectOfficeFileFormat(odt, 'unknown.bin')).toBe('odt');
        expect(DetectOfficeFileFormat(ods, 'unknown.bin')).toBe('ods');
        expect(DetectOfficeFileFormat(odp, 'unknown.bin')).toBe('odp');
        expect(DetectOfficeFileFormat(EncodeUtf8('# hi'), 'note.md')).toBe('md');
        expect(DetectOfficeFileFormat(EncodeUtf8('a,b\n1,2'), 'data.csv')).toBe('csv');
    });
});

describe('DocxOpenXmlAdapter lossless round-trip', () => {
    it.each(['clean', 'markup'] as const)('accepts row-property deletions without removing sibling rows in %s patches', ExportMode => {
        const adapter = new DocxOpenXmlAdapter();
        const source = ExtractSafeZipArchive(adapter.ExportToDocxBytes('Safe').Bytes);
        const rels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const addXml = (path: string, marker: string, xml: string) =>
            source.set(path, EncodeUtf8(DecodeUtf8(source.get(path)!).replace(marker, marker + xml)));
        addXml('word/document.xml', '<w:sectPr>', '<w:headerReference w:type="default" r:id="rId2"/>');
        addXml('word/_rels/document.xml.rels', '/>', `<Relationship Id="rId2" Type="${rels}/header" Target="header1.xml"/>`);
        addXml('[Content_Types].xml', '/>', '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>');
        const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
        const first = `<w:tr>${cell('First')}</w:tr>`;
        const last = `<w:tr><w:tc><w:p><w:del><w:r><w:delText>Old</w:delText></w:r></w:del><w:r><w:t>Last</w:t></w:r></w:p></w:tc></w:tr>`;
        const deleted = `<w:tr><w:trPr><w:del w:id="1"/></w:trPr>${cell('Deleted')}</w:tr>` +
            `<w:tr><w:trPr><w:del w:id="2"></w:del></w:trPr>${cell('Also deleted')}</w:tr>`;
        const header = `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:tbl>${first}${deleted}${last}</w:tbl></w:hdr>`;
        source.set('word/header1.xml', EncodeUtf8(header));
        const bytes = BuildSafeZipArchive([...source].map(([Name, Data]) => ({ Name, Data })));
        const patched = adapter.PatchDocxBytes(bytes, 'Safe', { ExportMode });
        expect(patched.Report.UsedLosslessPatch).toBe(true);
        const xml = DecodeUtf8(ExtractSafeZipArchive(patched.Bytes).get('word/header1.xml')!);
        expect(xml).toContain(`<w:tbl>${first}<w:tr>${cell('Last')}</w:tr></w:tbl>`);
    });

    it.each(['clean', 'markup'] as const)('preserves external comments hyperlinks while clearing review relationships in %s patches', ExportMode => {
        const adapter = new DocxOpenXmlAdapter();
        const source = ExtractSafeZipArchive(adapter.ExportToDocxBytes('Safe').Bytes);
        const link = '<Relationship Id="rId42" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/comments" TargetMode="External"/>';
        const review = '<Relationship Id="rId43" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>';
        const relPath = 'word/_rels/document.xml.rels';
        source.set(relPath, EncodeUtf8(DecodeUtf8(source.get(relPath)!).replace('</Relationships>', link + review + '</Relationships>')));
        const document = DecodeUtf8(source.get('word/document.xml')!).replace('<w:r>', '<w:hyperlink r:id="rId42"><w:r>').replace('</w:r>', '</w:r></w:hyperlink>');
        source.set('word/document.xml', EncodeUtf8(document));
        const bytes = BuildSafeZipArchive([...source].map(([Name, Data]) => ({ Name, Data })));
        const patched = ExtractSafeZipArchive(adapter.PatchDocxBytes(bytes, 'Safe', { ExportMode }).Bytes);
        expect(DecodeUtf8(patched.get('word/document.xml')!)).toContain('<w:hyperlink r:id="rId42">');
        const relationships = DecodeUtf8(patched.get(relPath)!);
        expect(relationships).toContain(link);
        expect(relationships).not.toContain('rId43');
    });

    it('does not reintroduce a deleted body row via imported Markdown or discard unrelated tracked runs', () => {
        const adapter = new DocxOpenXmlAdapter();
        const source = ExtractSafeZipArchive(adapter.ExportToDocxBytes('Safe').Bytes);
        const table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:tc></w:tr>' +
            '<w:tr><w:trPr><w:del w:id="2"/></w:trPr><w:tc><w:p><w:r><w:t>Removed</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
        const document = DecodeUtf8(source.get('word/document.xml')!)
            .replace('</w:p>', '<w:del w:id="1"><w:r><w:delText>Old</w:delText></w:r></w:del></w:p>' + table);
        source.set('word/document.xml', EncodeUtf8(document));
        const bytes = BuildSafeZipArchive([...source].map(([Name, Data]) => ({ Name, Data })));
        const imported = adapter.ImportFromDocxBytes(bytes);
        expect(imported.TrackedChanges[0].DeletedText).toBe('Old');
        expect(imported.Markdown).toContain('Header');
        expect(imported.Markdown).not.toContain('Removed');
        const patched = ExtractSafeZipArchive(adapter.PatchDocxBytes(bytes, imported.Markdown).Bytes);
        expect(DecodeUtf8(patched.get('word/document.xml')!)).not.toContain('Removed');
    });

    it('keeps unrelated header text between paragraph-mark and nested tracked deletions', () => {
        const adapter = new DocxOpenXmlAdapter();
        const source = ExtractSafeZipArchive(adapter.ExportToDocxBytes('Safe').Bytes);
        const header = '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
            '<w:p><w:pPr><w:rPr><w:del w:id="1"/></w:rPr></w:pPr><w:r><w:t>Keep me</w:t></w:r></w:p>' +
            '<w:p><w:del w:id="2"><w:r><w:delText>removed</w:delText></w:r>' +
            '<w:del w:id="3"/><w:del><w:r/></w:del></w:del><w:ins><w:r><w:t>Accepted</w:t></w:r></w:ins></w:p></w:hdr>';
        source.set('word/header1.xml', EncodeUtf8(header));
        const bytes = BuildSafeZipArchive([...source].map(([Name, Data]) => ({ Name, Data })));
        const patched = adapter.PatchDocxBytes(bytes, 'Safe');
        expect(patched.Report.UsedLosslessPatch).toBe(true);
        const xml = DecodeUtf8(ExtractSafeZipArchive(patched.Bytes).get('word/header1.xml')!);
        expect(xml).toContain('Keep me');
        expect(xml).toContain('Accepted');
        expect(xml).not.toMatch(/removed|w:del|w:ins/);
        expect(() => new SaxesParser({ xmlns: true }).write(xml).close()).not.toThrow();
    });

    it('refuses a malformed modified part instead of reporting a lossless patch', () => {
        const adapter = new DocxOpenXmlAdapter();
        const source = ExtractSafeZipArchive(adapter.ExportToDocxBytes('Safe').Bytes);
        source.set('word/header1.xml', EncodeUtf8('<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:del/></w:hdr>'));
        const bytes = BuildSafeZipArchive([...source].map(([Name, Data]) => ({ Name, Data })));
        expect(() => adapter.PatchDocxBytes(bytes, 'Safe')).toThrow(/header1.xml/);
    });

    it.each(['clean', 'markup'] as const)('rebuilds review history from scratch for %s exports', ExportMode => {
        const adapter = new DocxOpenXmlAdapter();
        const author = { Author: 'Reviewer', Date: '2026-01-01', AnchorKey: 'para:0' };
        const original = adapter.ExportToDocxBytes('Safe', {
            ExportMode: 'markup',
            Comments: [{ ...author, CommentID: 'old', BodyText: 'OLD_COMMENT' }],
            Suggestions: [{ ...author, DeletedText: 'OLD_DELETION', InsertedText: 'OLD_INSERTION' }],
        });
        const source = ExtractSafeZipArchive(original.Bytes);
        source.set('word/commentsIds.xml', EncodeUtf8('OLD_ID'));
        source.set('word/commentsExtended.xml', EncodeUtf8('OLD_EXTENSION'));
        source.set('word/_rels/comments.xml.rels', EncodeUtf8('OLD_RELS'));
        const bytes = BuildSafeZipArchive([...source].map(([Name, Data]) => ({ Name, Data })));
        const patched = adapter.PatchDocxBytes(bytes, 'Safe', {
            ExportMode, Comments: [{ ...author, CommentID: 'new', BodyText: 'NEW_COMMENT' }],
        });
        expect(patched.Report.UsedLosslessPatch).toBe(true);
        const parts = ExtractSafeZipArchive(patched.Bytes);
        const xml = [...parts.values()].map(part => DecodeUtf8(part)).join('');
        expect(xml).not.toContain('OLD_');
        expect(parts.has('word/comments.xml')).toBe(ExportMode === 'markup');
        if (ExportMode === 'markup') expect(xml).toContain('NEW_COMMENT');
        else expect(xml).not.toMatch(/comments\.xml|relationships\/comments|w:comment|NEW_COMMENT/);
    });

    it('preserves headers, footers, footnotes, SmartArt, media, and untouched <w:pPr> byte-for-byte on PatchDocxBytes', () => {
        const headerBytes = EncodeUtf8('<?xml version="1.0"?><w:hdr><w:p><w:r><w:t>CONFIDENTIAL HEADER</w:t></w:r></w:p></w:hdr>');
        const footerBytes = EncodeUtf8('<?xml version="1.0"?><w:ftr><w:p><w:r><w:t>Page 1 of 10</w:t></w:r></w:p></w:ftr>');
        const footnoteBytes = EncodeUtf8('<?xml version="1.0"?><w:footnotes><w:footnote w:id="1"><w:p><w:r><w:t>Citation 1</w:t></w:r></w:p></w:footnote></w:footnotes>');
        const smartArtBytes = EncodeUtf8('<?xml version="1.0"?><dgm:dataModel name="OrgChart"/>');
        const logoBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

        const documentXml =
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<w:document xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<w:body>' +
            '<w:p w14:paraId="AAAA0001"><w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Executive Brief</w:t></w:r></w:p>' +
            '<w:p w14:paraId="AAAA0002"><w:pPr><w:spacing w:after="200"/></w:pPr><w:r><w:t>Revenue grew </w:t></w:r><w:del w:id="1" w:author="Alice" w:date="2026-12-01T10:00:00Z"><w:r><w:delText>12%</w:delText></w:r></w:del><w:ins w:id="2" w:author="Alice" w:date="2026-12-01T10:00:00Z"><w:r><w:t>18%</w:t></w:r></w:ins></w:p>' +
            '<w:p w14:paraId="AAAA0003"><w:pPr><w:ind w:left="720"/></w:pPr><w:r><w:t>Untouched legal disclaimer.</w:t></w:r></w:p>' +
            '<w:sectPr/>' +
            '</w:body></w:document>';

        const commentsXml =
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
            '<w:comment w:id="1" w:author="Bob" w:date="2026-12-01T12:00:00Z" w:initials="BB"><w:p><w:r><w:t>Verify Q4 figure</w:t></w:r></w:p></w:comment>' +
            '</w:comments>';

        const sourceDocx = BuildSafeZipArchive([
            { Name: '[Content_Types].xml', Data: EncodeUtf8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>') },
            { Name: '_rels/.rels', Data: EncodeUtf8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') },
            { Name: 'word/_rels/document.xml.rels', Data: EncodeUtf8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>') },
            { Name: 'word/document.xml', Data: EncodeUtf8(documentXml) },
            { Name: 'word/comments.xml', Data: EncodeUtf8(commentsXml) },
            { Name: 'word/header1.xml', Data: headerBytes },
            { Name: 'word/footer1.xml', Data: footerBytes },
            { Name: 'word/footnotes.xml', Data: footnoteBytes },
            { Name: 'word/diagrams/data1.xml', Data: smartArtBytes },
            { Name: 'word/media/logo.png', Data: logoBytes },
        ]);

        const imported = new DocxOpenXmlAdapter().ImportFromDocxBytes(sourceDocx, { FileName: 'brief.docx' });
        expect(imported.Markdown).toContain('# Executive Brief');
        expect(imported.TrackedChanges.length).toBe(2);
        expect(imported.TrackedChanges.some((t) => t.DeletedText === '12%')).toBe(true);
        expect(imported.TrackedChanges.some((t) => t.InsertedText === '18%')).toBe(true);
        expect(imported.Comments.length).toBe(1);
        expect(imported.Comments[0].BodyText).toBe('Verify Q4 figure');
        expect(imported.Report.PreservedPassThroughParts).toContain('word/diagrams/data1.xml');
        expect(imported.Report.PreservedPassThroughParts).toContain('word/media/logo.png');

        // Mutate paragraph 2, leave paragraph 3 untouched, add new comment + suggestion in markup mode
        const updatedMd = [
            '# Executive Brief',
            'Revenue grew 22% year-over-year.',
            'Untouched legal disclaimer.',
        ].join('\n\n');

        const patched = new DocxOpenXmlAdapter().PatchDocxBytes(sourceDocx, updatedMd, {
            FileName: 'brief-v2.docx',
            ExportMode: 'markup',
            Author: 'Amith',
            Comments: [
                {
                    CommentID: 'c-new',
                    Author: 'Amith',
                    Date: '2026-12-20T12:00:00Z',
                    BodyText: 'Updated with audited numbers.',
                },
            ],
            Suggestions: [
                {
                    Author: 'Sage',
                    Date: '2026-12-20T12:05:00Z',
                    DeletedText: '22%',
                    InsertedText: '22.4%',
                    AnchorKey: 'para:1',
                },
            ],
            MJBlocks: [],
            DesignConfig: { PresetID: 'executive-memo' },
        });

        expect(patched.Report.UsedLosslessPatch).toBe(true);
        const outEntries = ExtractSafeZipArchive(patched.Bytes);

        // Byte-for-byte preservation proofs!
        expect(bytesEqual(outEntries.get('word/header1.xml'), headerBytes)).toBe(true);
        expect(bytesEqual(outEntries.get('word/footer1.xml'), footerBytes)).toBe(true);
        expect(bytesEqual(outEntries.get('word/footnotes.xml'), footnoteBytes)).toBe(true);
        expect(bytesEqual(outEntries.get('word/diagrams/data1.xml'), smartArtBytes)).toBe(true);
        expect(bytesEqual(outEntries.get('word/media/logo.png'), logoBytes)).toBe(true);

        const patchedDocXml = DecodeUtf8(outEntries.get('word/document.xml')!);
        expect(patchedDocXml).toContain('<w:pPr><w:ind w:left="720"/></w:pPr>');
        expect(patchedDocXml).toContain('Untouched legal disclaimer.');
        expect(patchedDocXml).toContain('Revenue grew 22% year-over-year.');
        expect(patchedDocXml).toContain('<w:delText xml:space="preserve">22%</w:delText>');
        expect(patchedDocXml).toContain('<w:t xml:space="preserve">22.4%</w:t>');

        const reimported = new DocxOpenXmlAdapter().ImportFromDocxBytes(patched.Bytes);
        expect(reimported.Comments.some((c) => c.BodyText === 'Updated with audited numbers.')).toBe(true);
        expect(reimported.DesignConfig?.PresetID).toBe('executive-memo');
    });
});

describe('XlsxCommentSyncAdapter bidirectional Excel comments', () => {
    it('round-trips legacy and modern threaded Excel comments without breaking untouched sheets', () => {
        const wb: WorkbookSpec = {
            WorkbookID: 'wb-cmt',
            Title: 'Forecast',
            ActiveSheetID: 's1',
            Worksheets: [
                {
                    SheetID: 's1',
                    Name: 'Revenue',
                    Rows: [{ RowID: 'r1', Index: 1 }, { RowID: 'r2', Index: 2 }],
                    Columns: [{ ColumnID: 'c1', Index: 1, Letter: 'A' }, { ColumnID: 'c2', Index: 2, Letter: 'B' }],
                    Cells: {
                        A1: { Address: 'A1', RowID: 'r1', ColumnID: 'c1', RawValue: 'Q1' },
                        B1: { Address: 'B1', RowID: 'r1', ColumnID: 'c2', RawValue: 1200 },
                    },
                    FrozenRows: 0, FrozenColumns: 0, FilterSpecs: [], ValidationRules: [], ConditionalFormats: [],
                    LiveTables: [], Charts: [], EmbeddedArtifacts: [],
                },
            ],
            NamedRanges: [],
            CreatedAt: new Date().toISOString(),
            UpdatedAt: new Date().toISOString(),
        };

        const xlsxBytes = new SpreadsheetEngine().ExportToXlsxBytes(wb, true, {
            SkipEvaluate: true,
            ExportMode: 'markup',
            IncludeComments: true,
            AnchoredComments: [
                {
                    CommentID: 'thr-1',
                    Author: 'Dana',
                    Date: '2026-12-20T09:00:00Z',
                    BodyText: 'Check EMEA seasonality',
                    AnchorKey: 'Revenue!B1',
                    Replies: [
                        { Author: 'Eli', Date: '2026-12-20T09:30:00Z', BodyText: 'Adjusted +4%.' },
                    ],
                },
            ],
        });

        const parsed = new XlsxCommentSyncAdapter().ParseXlsxComments(xlsxBytes);
        expect(parsed.some((c) => c.AnchorKey === 'Revenue!B1' && c.BodyText === 'Check EMEA seasonality')).toBe(true);
        const threaded = parsed.find((c) => c.Replies && c.Replies.length > 0);
        expect(threaded?.Replies?.[0].BodyText).toBe('Adjusted +4%.');

        const entries = ExtractSafeZipArchive(xlsxBytes);
        expect(entries.has('xl/comments1.xml')).toBe(true);
        expect(entries.has('xl/threadedComments/threadedComment1.xml')).toBe(true);
        expect(entries.has('xl/persons/person.xml')).toBe(true);
    });
});

describe('PptxPatchAdapter lossless round-trip', () => {
    it('preserves slide master, theme, animations (<p:timing>), media, and syncs PowerPoint comments', () => {
        const deck: SlideDeckSpec = {
            SchemaVersion: '1.0',
            DeckID: 'deck-1',
            Title: 'Board Review',
            AspectRatio: '16:9',
            Theme: { ...SLIDE_DECK_THEME_PRESETS[0] },
            Master: { ShowSlideNumbers: true, ShowDate: false },
            Slides: [
                {
                    SlideID: 's1',
                    SlideNumber: 1,
                    Layout: 'TitleAndBody',
                    Title: 'Q4 Highlights',
                    SpeakerNotes: 'Original notes',
                    Regions: [{ RegionID: 'r1', Label: 'Body', Kind: 'rich-text', MarkdownContent: 'ARR up 40%' }],
                },
            ],
            UpdatedAt: new Date().toISOString(),
        };
        const baseBytes = new SlideDeckEngine().ExportDeckToPptxBytes(deck);
        const entries = ExtractSafeZipArchive(baseBytes);
        const mediaBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6]);
        entries.set('ppt/media/hero.jpg', mediaBytes);
        const slide1 = DecodeUtf8(entries.get('ppt/slides/slide1.xml')!);
        entries.set(
            'ppt/slides/slide1.xml',
            EncodeUtf8(slide1.replace('</p:sld>', '<p:timing><p:tnLst/></p:timing></p:sld>'))
        );

        const richPptx = BuildSafeZipArchive(Array.from(entries.entries()).map(([Name, Data]) => ({ Name, Data })));
        const masterBefore = entries.get('ppt/slideMasters/slideMaster1.xml');
        const themeBefore = entries.get('ppt/theme/theme1.xml');

        const updatedDeck: SlideDeckSpec = {
            ...deck,
            Slides: [
                {
                    ...deck.Slides[0],
                    Title: 'Q4 Audited Highlights',
                    SpeakerNotes: 'Updated presenter notes',
                    Regions: [{ RegionID: 'r1', Label: 'Body', Kind: 'rich-text', MarkdownContent: 'ARR up 44%' }],
                },
            ],
        };

        const patched = new PptxPatchAdapter().PatchPptxBytes(richPptx, updatedDeck, {
            FileName: 'board.pptx',
            ExportMode: 'markup',
            Author: 'Amith',
            Comments: [
                {
                    CommentID: 'pc-1',
                    Author: 'Amith',
                    Date: '2026-12-20T11:00:00Z',
                    BodyText: 'Highlight enterprise net retention',
                    AnchorKey: 'slide:1',
                },
            ],
        });

        expect(patched.Report.UsedLosslessPatch).toBe(true);
        const outEntries = ExtractSafeZipArchive(patched.Bytes);
        expect(bytesEqual(outEntries.get('ppt/media/hero.jpg'), mediaBytes)).toBe(true);
        if (masterBefore) expect(bytesEqual(outEntries.get('ppt/slideMasters/slideMaster1.xml'), masterBefore)).toBe(true);
        if (themeBefore) expect(bytesEqual(outEntries.get('ppt/theme/theme1.xml'), themeBefore)).toBe(true);

        const patchedSlideXml = DecodeUtf8(outEntries.get('ppt/slides/slide1.xml')!);
        expect(patchedSlideXml).toContain('<p:timing><p:tnLst/></p:timing>');
        expect(patchedSlideXml).toContain('Q4 Audited Highlights');
        expect(patchedSlideXml).toContain('ARR up 44%');

        const comments = new PptxPatchAdapter().ParsePptxComments(patched.Bytes);
        expect(comments.length).toBe(1);
        expect(comments[0].BodyText).toBe('Highlight enterprise net retention');
        expect(comments[0].AnchorKey).toBe('slide:1');
    });
});

describe('OdfOpenDocumentAdapter (.odt, .ods, .odp)', () => {
    it('round-trips .odt with tracked changes, annotations, and byte-for-byte styles.xml preservation', () => {
        const created = new OdfOpenDocumentAdapter().ExportToOdtBytes('# Roadmap\n\nLaunch Phase 1', {
            FileName: 'roadmap.odt',
            ExportMode: 'markup',
            Author: 'Amith',
            Suggestions: [{ Author: 'Amith', Date: '2026-12-20T10:00:00Z', DeletedText: 'Phase 1', InsertedText: '' }],
            Comments: [{ CommentID: 'a1', Author: 'Amith', Date: '2026-12-20T10:00:00Z', BodyText: 'Confirm timeline' }],
        });
        const origEntries = ExtractSafeZipArchive(created.Bytes);
        const stylesBefore = origEntries.get('styles.xml');

        const imported = new OdfOpenDocumentAdapter().ImportFromOdtBytes(created.Bytes, { FileName: 'roadmap.odt' });
        expect(imported.Markdown).toContain('# Roadmap');
        expect(imported.TrackedChanges.length).toBe(1);
        expect(imported.Comments.some((c) => c.BodyText === 'Confirm timeline')).toBe(true);

        const patched = new OdfOpenDocumentAdapter().PatchOdtBytes(created.Bytes, '# Roadmap\n\nLaunch Phase 2');
        expect(patched.Report.UsedLosslessPatch).toBe(true);
        const patchedEntries = ExtractSafeZipArchive(patched.Bytes);
        expect(bytesEqual(patchedEntries.get('styles.xml'), stylesBefore)).toBe(true);
        expect(DecodeUtf8(patchedEntries.get('mimetype')!)).toBe('application/vnd.oasis.opendocument.text');
    });

    it('round-trips .ods with OpenFormula conversion and cell annotations', () => {
        const wb: WorkbookSpec = {
            WorkbookID: 'wb-ods',
            Title: 'Budget',
            ActiveSheetID: 's1',
            Worksheets: [
                {
                    SheetID: 's1',
                    Name: 'Plan',
                    Rows: [{ RowID: 'r1', Index: 1 }, { RowID: 'r2', Index: 2 }, { RowID: 'r3', Index: 3 }],
                    Columns: [{ ColumnID: 'c1', Index: 1, Letter: 'A' }],
                    Cells: {
                        A1: { Address: 'A1', RowID: 'r1', ColumnID: 'c1', RawValue: 10 },
                        A2: { Address: 'A2', RowID: 'r2', ColumnID: 'c1', RawValue: 25 },
                        A3: { Address: 'A3', RowID: 'r3', ColumnID: 'c1', RawValue: 35, Formula: '=SUM(A1:A2)' },
                    },
                    FrozenRows: 0, FrozenColumns: 0, FilterSpecs: [], ValidationRules: [], ConditionalFormats: [],
                    LiveTables: [], Charts: [], EmbeddedArtifacts: [],
                },
            ],
            NamedRanges: [],
            CreatedAt: '',
            UpdatedAt: '',
        };
        const ods = new OdfOpenDocumentAdapter().ExportToOdsBytes(wb, {
            FileName: 'budget.ods',
            ExportMode: 'markup',
            Comments: [{ CommentID: 'o1', Author: 'Pat', Date: '2026-12-20T10:00:00Z', BodyText: 'Total verified', AnchorKey: 'Plan!A3' }],
        });
        expect(new OdfOpenDocumentAdapter().ConvertExcelToOpenFormula('=SUM(A1:A2)')).toBe('of:=SUM([.A1:.A2])');
        expect(new OdfOpenDocumentAdapter().ConvertOpenFormulaToExcel('of:=SUM([.A1:.A2])')).toBe('=SUM(A1:A2)');

        const imported = new OdfOpenDocumentAdapter().ImportFromOdsBytes(ods.Bytes, { FileName: 'budget.ods' });
        expect(imported.Workbook.Worksheets[0].Cells['A3'].Formula).toBe('=SUM(A1:A2)');
        expect(imported.Comments.some((c) => c.BodyText === 'Total verified')).toBe(true);
    });

    it('round-trips .odp with slides, speaker notes, and annotations', () => {
        const deck: SlideDeckSpec = {
            SchemaVersion: '1.0',
            DeckID: 'odp-1',
            Title: 'Pitch',
            AspectRatio: '16:9',
            Theme: { ...SLIDE_DECK_THEME_PRESETS[0] },
            Master: { ShowSlideNumbers: true, ShowDate: false },
            Slides: [
                {
                    SlideID: 'sl1',
                    SlideNumber: 1,
                    Layout: 'TitleAndBody',
                    Title: 'Welcome',
                    SpeakerNotes: 'Greet investors warmly',
                    Regions: [{ RegionID: 'r1', Label: 'Body', Kind: 'rich-text', MarkdownContent: 'Key thesis statement' }],
                },
            ],
            UpdatedAt: '',
        };
        const odp = new OdfOpenDocumentAdapter().ExportToOdpBytes(deck, {
            FileName: 'pitch.odp',
            ExportMode: 'markup',
            Comments: [{ CommentID: 'c1', Author: 'Sam', Date: '2026-12-20T10:00:00Z', BodyText: 'Tighten intro', AnchorKey: 'slide:1' }],
        });
        const imported = new OdfOpenDocumentAdapter().ImportFromOdpBytes(odp.Bytes, { FileName: 'pitch.odp' });
        expect(imported.Deck.Slides[0].Title).toBe('Welcome');
        expect(imported.Deck.Slides[0].SpeakerNotes).toBe('Greet investors warmly');
        expect(imported.Comments.some((c) => c.BodyText === 'Tighten intro')).toBe(true);
    });
});
