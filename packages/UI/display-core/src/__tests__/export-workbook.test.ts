import { describe, expect, it } from 'vitest';
import type { IDataFieldSchema } from '../types/dataset-schema.js';
import {
  BuildExportFileName,
  EXPORT_MAX_RECORDS,
  ExportTabularToCsv,
  ExportTabularToXlsx,
  FormatExportLimitNotice,
  NeutralizeSpreadsheetFormula,
  SchemaFieldsToExportColumns,
  type ExportColumnSpec,
} from '../utils/export-workbook.util.js';

/** Minimal pure ZIP (STORE) reader to inspect every XML entry in generated `.xlsx` buffers. */
function readStoredZipEntries(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, string>();
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    expect(method).toBe(0); // STORE
    const compressedSize = view.getUint32(offset + 18, true);
    const uncompressedSize = view.getUint32(offset + 22, true);
    expect(compressedSize).toBe(uncompressedSize);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    const data = decoder.decode(bytes.subarray(dataStart, dataStart + compressedSize));
    entries.set(name, data);
    offset = dataStart + compressedSize;
  }
  return entries;
}

describe('MJ#8312 — L0 Tabular Export Workbook Engine (CSV & OOXML .xlsx)', () => {
  it('builds deterministic filenames from title and local YYYY-MM-DD date while preserving Unicode titles', () => {
    const fixedDate = new Date(2026, 11, 30, 23, 45, 0); // Late local evening to catch UTC rollover bugs
    expect(BuildExportFileName('Active Deals / Q4', 'csv', fixedDate)).toBe('Active-Deals-Q4-2026-12-30.csv');
    expect(BuildExportFileName('Revenue: North America', 'xlsx', fixedDate)).toBe('Revenue-North-America-2026-12-30.xlsx');
    expect(BuildExportFileName('Pipeline Chart', 'png', fixedDate)).toBe('Pipeline-Chart-2026-12-30.png');
    expect(BuildExportFileName('   ', 'csv', fixedDate)).toBe('export-2026-12-30.csv');
    expect(BuildExportFileName('売上レポート', 'csv', fixedDate)).toBe('売上レポート-2026-12-30.csv');
    expect(BuildExportFileName('Résumé', 'xlsx', fixedDate)).toBe('Résumé-2026-12-30.xlsx');
  });

  it('matches Angular EXPORT_MAX_RECORDS ceiling constant and messages', () => {
    expect(EXPORT_MAX_RECORDS).toBe(100_000);
    expect(FormatExportLimitNotice(125_000, EXPORT_MAX_RECORDS, 'query')).toBe(
      'This export is limited to the first 100,000 of 125,000 rows. Refine the query to include the rest.',
    );
    expect(FormatExportLimitNotice(125_000, EXPORT_MAX_RECORDS, 'view')).toBe(
      'This export is limited to the first 100,000 of 125,000 rows. Narrow the view with a filter to include the rest.',
    );
  });

  it('exports CSV and Excel with ordered visible columns, typed Excel cells, and formula-injection escaping', () => {
    const columns: ExportColumnSpec[] = [
      { Name: 'Label', Header: 'Deal Name', Type: 'string' },
      { Name: 'Amount', Header: 'Deal Value', Type: 'currency' },
      { Name: 'Margin', Header: 'Margin %', Type: 'percent' },
      { Name: 'Score', Header: 'Score', Type: 'number' },
      { Name: 'Won', Header: 'Closed Won', Type: 'boolean' },
      { Name: 'CloseDate', Header: 'Close Date', Type: 'date' },
    ];
    const rows = [
      {
        Label: '=SUM(A1:A5)',
        Amount: 12500.5,
        Margin: 0.42,
        Score: -42.5,
        Won: true,
        CloseDate: new Date('2026-06-15T00:00:00.000Z'),
        HiddenSecret: 'MUST_NOT_APPEAR',
      },
      {
        Label: '+cmd|calc',
        Amount: -500,
        Margin: 0.15,
        Score: 100,
        Won: false,
        CloseDate: '2026-07-01T14:30:00.000Z',
        HiddenSecret: 'ALSO_HIDDEN',
      },
      {
        Label: '@HYPERLINK("evil")',
        Amount: 0,
        Margin: 0,
        Score: 0,
        Won: false,
        CloseDate: null,
      },
      {
        Label: '-2+3',
        Amount: 10,
        Margin: 0.1,
        Score: 1,
        Won: true,
        CloseDate: null,
      },
      {
        Label: '\t=1+1',
        Amount: 20,
        Margin: 0.2,
        Score: 2,
        Won: true,
        CloseDate: null,
      },
    ];

    // CSV verification
    const csv = ExportTabularToCsv(rows, columns);
    const lines = csv.split('\n');
    expect(lines[0]).toBe('Deal Name,Deal Value,Margin %,Score,Closed Won,Close Date');
    expect(lines[1]).toContain("'=SUM(A1:A5),12500.5,0.42,-42.5,true,2026-06-15T00:00:00.000Z");
    expect(lines[2]).toContain("'+cmd|calc,-500,0.15,100,false,2026-07-01T14:30:00.000Z");
    expect(lines[3]).toContain(`"'@HYPERLINK(""evil"")"`);
    expect(lines[4]).toContain("'-2+3,10");
    expect(lines[5]).toContain("'\t=1+1,20");
    expect(csv).not.toContain('HiddenSecret');
    expect(csv).not.toContain('MUST_NOT_APPEAR');

    // Excel (.xlsx) verification
    const xlsxBytes = ExportTabularToXlsx(rows, columns, { SheetName: 'Deals: Q4/2026' });
    // Valid PKZIP magic header & EOCD trailer
    expect(xlsxBytes[0]).toBe(0x50);
    expect(xlsxBytes[1]).toBe(0x4b);
    expect(xlsxBytes[2]).toBe(0x03);
    expect(xlsxBytes[3]).toBe(0x04);

    const entries = readStoredZipEntries(xlsxBytes);
    expect(entries.has('[Content_Types].xml')).toBe(true);
    expect(entries.has('_rels/.rels')).toBe(true);
    expect(entries.has('xl/workbook.xml')).toBe(true);
    expect(entries.has('xl/_rels/workbook.xml.rels')).toBe(true);
    expect(entries.has('xl/styles.xml')).toBe(true);
    expect(entries.has('xl/worksheets/sheet1.xml')).toBe(true);

    const workbookXml = entries.get('xl/workbook.xml')!;
    // Disallowed Excel tab characters (`:` and `/`) stripped cleanly
    expect(workbookXml).toContain('name="Deals Q4 2026"');

    const sheetXml = entries.get('xl/worksheets/sheet1.xml')!;
    // Ordered headers on row 1
    expect(sheetXml).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Deal Name</t></is></c>');
    expect(sheetXml).toContain('<c r="B1" s="1" t="inlineStr"><is><t xml:space="preserve">Deal Value</t></is></c>');
    expect(sheetXml).toContain('<c r="C1" s="1" t="inlineStr"><is><t xml:space="preserve">Margin %</t></is></c>');
    expect(sheetXml).toContain('<c r="D1" s="1" t="inlineStr"><is><t xml:space="preserve">Score</t></is></c>');
    expect(sheetXml).toContain('<c r="E1" s="1" t="inlineStr"><is><t xml:space="preserve">Closed Won</t></is></c>');
    expect(sheetXml).toContain('<c r="F1" s="1" t="inlineStr"><is><t xml:space="preserve">Close Date</t></is></c>');

    // Formula-injection strings neutralized with leading apostrophe in inlineStr
    expect(sheetXml).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">&apos;=SUM(A1:A5)</t></is></c>');
    expect(sheetXml).toContain('<c r="A3" t="inlineStr"><is><t xml:space="preserve">&apos;+cmd|calc</t></is></c>');
    expect(sheetXml).toContain('<c r="A4" t="inlineStr"><is><t xml:space="preserve">&apos;@HYPERLINK(&quot;evil&quot;)</t></is></c>');
    expect(sheetXml).toContain('<c r="A5" t="inlineStr"><is><t xml:space="preserve">&apos;-2+3</t></is></c>');
    expect(sheetXml).toContain('<c r="A6" t="inlineStr"><is><t xml:space="preserve">&apos;\t=1+1</t></is></c>');

    // Typed Excel cells: currency (s="4"), percent (s="5"), negative number (t="n"), booleans (t="b"), date (s="2"), datetime (s="3")
    expect(sheetXml).toContain('<c r="B2" t="n" s="4"><v>12500.5</v></c>');
    expect(sheetXml).toContain('<c r="C2" t="n" s="5"><v>0.42</v></c>');
    expect(sheetXml).toContain('<c r="D2" t="n"><v>-42.5</v></c>');
    expect(sheetXml).toContain('<c r="E2" t="b"><v>1</v></c>');
    expect(sheetXml).toContain('<c r="E3" t="b"><v>0</v></c>');
    expect(sheetXml).toContain('<c r="F2" s="2"><v>46188</v></c>'); // 2026-06-15 UTC serial date
    const f3Match = sheetXml.match(/<c r="F3" s="3"><v>([0-9.]+)<\/v><\/c>/);
    expect(f3Match).not.toBeNull();
    expect(Number(f3Match![1])).toBeCloseTo(46204 + 14.5 / 24, 10); // 2026-07-01T14:30:00Z
    expect(sheetXml).not.toContain('HiddenSecret');
    expect(sheetXml).not.toContain('MUST_NOT_APPEAR');
  });

  it('neutralizes all OWASP formula triggers cleanly', () => {
    for (const prefix of ['=', '+', '-', '@', '\t', '\r']) {
      expect(NeutralizeSpreadsheetFormula(`${prefix}PAYLOAD`)).toBe(`'${prefix}PAYLOAD`);
    }
    expect(NeutralizeSpreadsheetFormula('Safe Text')).toBe('Safe Text');
  });

  it('escapes XML special characters (&, <, >, ", apostrophe) in headers and cells and handles Excel limits', () => {
    const columns: ExportColumnSpec[] = [
      { Name: 'Label', Header: 'R&D <Dept> "A"', Type: 'string' },
      { Name: 'Notes', Header: 'Long Notes', Type: 'string' },
      { Name: 'BadDate', Header: 'Bad Date', Type: 'date' },
    ];
    const hugeText = 'x'.repeat(40_000);
    const invalidDate = new Date('not-a-valid-date');
    const rows = [
      { Label: 'AT&T <Corp> "East" & Co\'s', Notes: hugeText, BadDate: invalidDate },
    ];

    // CSV must not throw on invalid Date
    const csv = ExportTabularToCsv(rows, columns);
    expect(csv).toContain('AT&T <Corp> ""East"" & Co\'s');

    // Excel: reserved "History" sheet name renamed
    const historyEntries = readStoredZipEntries(ExportTabularToXlsx(rows, columns, { SheetName: 'History' }));
    expect(historyEntries.get('xl/workbook.xml')).toContain('name="History Data"');
    const lowerHistoryEntries = readStoredZipEntries(ExportTabularToXlsx(rows, columns, { SheetName: 'history' }));
    expect(lowerHistoryEntries.get('xl/workbook.xml')).toContain('name="History Data"');

    // Excel: leading/trailing apostrophes stripped (including after 31-char truncation)
    const quoteEntries = readStoredZipEntries(ExportTabularToXlsx(rows, columns, { SheetName: "'Quarterly Report'" }));
    expect(quoteEntries.get('xl/workbook.xml')).toContain('name="Quarterly Report"');
    const longQuoteTitle = `${'A'.repeat(30)}'extra`;
    const longQuoteEntries = readStoredZipEntries(ExportTabularToXlsx(rows, columns, { SheetName: longQuoteTitle }));
    expect(longQuoteEntries.get('xl/workbook.xml')).toContain(`name="${'A'.repeat(30)}"`);

    // XML escaping & 32,767 cell text limit & invalid Date handled safely
    const sheetXml = historyEntries.get('xl/worksheets/sheet1.xml')!;
    expect(sheetXml).toContain('R&amp;D &lt;Dept&gt; &quot;A&quot;');
    expect(sheetXml).toContain('AT&amp;T &lt;Corp&gt; &quot;East&quot; &amp; Co&apos;s');
    // Assert zero unescaped ampersands anywhere in worksheet XML
    expect(sheetXml.replace(/&(amp|lt|gt|quot|apos);/g, '')).not.toContain('&');

    // Cell B2 text length capped at Excel's 32,767 char ceiling
    const b2Match = sheetXml.match(/<c r="B2" t="inlineStr"><is><t xml:space="preserve">([^<]*)<\/t><\/is><\/c>/);
    expect(b2Match).not.toBeNull();
    expect(b2Match![1]!.length).toBe(32_767);

    // Invalid Date serialized as empty string without throwing
    expect(sheetXml).toContain('<c r="C2" t="inlineStr"><is><t xml:space="preserve"></t></is></c>');
  });

  it('maps field.Format currency/percent with CurrencyCode and PercentScale into typed Excel styles', () => {
    const fields: IDataFieldSchema[] = [
      { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
      { Name: 'RevenueEur', DisplayName: 'Revenue (EUR)', DataType: 'number', Format: { Kind: 'currency', CurrencyCode: 'EUR' } },
      { Name: 'RevenueUsd', DisplayName: 'Revenue (USD)', DataType: 'number', Format: { Kind: 'currency', CurrencyCode: 'USD' } },
      { Name: 'WinRate', DisplayName: 'Win Rate', DataType: 'number', Format: { Kind: 'percent', Scale: 'whole' } },
    ];
    const cols = SchemaFieldsToExportColumns(fields);
    expect(cols[1]).toEqual({ Name: 'RevenueEur', Header: 'Revenue (EUR)', Type: 'currency', CurrencyCode: 'EUR' });
    expect(cols[2]).toEqual({ Name: 'RevenueUsd', Header: 'Revenue (USD)', Type: 'currency', CurrencyCode: 'USD' });
    expect(cols[3]).toEqual({ Name: 'WinRate', Header: 'Win Rate', Type: 'percent', PercentScale: 'whole' });

    const entries = readStoredZipEntries(
      ExportTabularToXlsx(
        [{ Name: 'EMEA', RevenueEur: 4500.25, RevenueUsd: 5000, WinRate: 42.5 }],
        cols,
        { SheetName: 'Regional' },
      ),
    );
    const stylesXml = entries.get('xl/styles.xml')!;
    const sheetXml = entries.get('xl/worksheets/sheet1.xml')!;
    expect(stylesXml).toContain('numFmtId="168" formatCode="€#,##0.00"');
    expect(sheetXml).toContain('<c r="B2" t="n" s="6"><v>4500.25</v></c>');
    expect(sheetXml).toContain('<c r="C2" t="n" s="4"><v>5000</v></c>');
    // Whole percent 42.5 scaled to 0.425 so Excel 0.0% renders 42.5%
    expect(sheetXml).toContain('<c r="D2" t="n" s="5"><v>0.425</v></c>');
  });
});
