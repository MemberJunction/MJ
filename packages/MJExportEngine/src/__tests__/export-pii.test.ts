import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnchorVerbatimSpans, PIIProtectionEngine, type IPIIDecisionModel } from '@memberjunction/pii-protection';
import { ExportEngine } from '../export-engine.js';
import type { ExportFormat, ExportPIIPolicyOptions, ExportResult } from '../types.js';

const rows = [
    { Ref: '11223344-5566-4789-8abc-123456789012', Email: 'one@example.org', Secret: 'private note', Public: 'info@example.org' },
    { Ref: '22334455-6677-489a-8bcd-234567890123', Email: 'two@example.org', Secret: 'second note', Public: 'help@example.org' },
];

const piiPolicy: ExportPIIPolicyOptions = {
    Profile: 'StructuredPII',
    Mode: 'replace',
    EntityTypes: ['EMAIL_ADDRESS'],
    AllowPaths: ['[].Public', '[].Secret'],
    ForceRedactPaths: ['[].Secret'],
};

async function content(result: ExportResult, format: ExportFormat): Promise<string> {
    expect(result.success, result.error).toBe(true);
    if (!result.data) throw new Error('Missing export bytes');
    if (format !== 'excel') return new TextDecoder().decode(result.data);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(result.data).buffer);
    return JSON.stringify(workbook.worksheets.map(sheet => sheet.getSheetValues()));
}

afterEach(() => vi.restoreAllMocks());

const nameModel: IPIIDecisionModel = {
    Name: 'Local test model', TrustTier: 'Local', SupportsCandidateVerification: false, SupportsSpanExtraction: true,
    ExtractSpans: async ({ Texts }) => Texts.map(text => AnchorVerbatimSpans(text, [
        { EntityType: 'PERSON', Value: 'Ada Lovelace', Score: 1 }, // Certain match in this fixture.
    ])),
};


describe.each(ExportEngine.GetSupportedFormats())('%s PII policy', format => {
    it.each([
        { Profile: 'EnterpriseNER' },
        { Profile: 'HIPAA_SafeHarbor' },
        { EntityTypes: ['PERSON', 'EMAIL_ADDRESS'] },
    ] satisfies ExportPIIPolicyOptions[])('refuses unsupported semantic detection before scanning %j', async policy => {
        const scrub = vi.spyOn(PIIProtectionEngine.prototype, 'ScrubStructured');
        const result = await ExportEngine.Export(rows, { format, piiPolicy: policy });
        expect(result.success).toBe(false);
        expect(result.data).toBeUndefined();
        expect(result.error).toContain('Stage-2');
        expect(scrub).not.toHaveBeenCalled();
    });

    it('redacts semantic and structured fields with a configured model', async () => {
        const data = [{ Name: 'Ada Lovelace', Email: 'ada@example.org' }];
        const result = await ExportEngine.Export(data, {
            format, piiPolicy: { Profile: 'EnterpriseNER', Stage2Model: nameModel },
        });
        const text = await content(result, format);
        expect(text).toContain('[REDACTED_PERSON]');
        expect(text).toContain('[REDACTED_EMAIL_ADDRESS]');
        expect(text).not.toContain('Ada Lovelace');
        expect(text).not.toContain('ada@example.org');
    });

    it('exports no bytes when a configured engine returns a degraded result', async () => {
        const engine = new PIIProtectionEngine({ Stage2Model: nameModel });
        const fallback = await new PIIProtectionEngine().ScrubStructured(rows, { EntityTypes: ['PERSON'] });
        expect(fallback.Stage2Degraded).toBe(true);
        vi.spyOn(engine, 'ScrubStructured').mockResolvedValueOnce(fallback);
        const result = await ExportEngine.Export(rows, { format, piiPolicy: { Engine: engine, EntityTypes: ['PERSON'] } });
        expect(result.success).toBe(false);
        expect(result.error).toContain('PII Stage 2 failed closed');
        expect(result.data).toBeUndefined();
    });

    it('skips detection entirely when the policy is omitted', async () => {
        const scrub = vi.spyOn(PIIProtectionEngine.prototype, 'ScrubStructured');
        const text = await content(await ExportEngine.Export(rows, { format }), format);
        expect(scrub).not.toHaveBeenCalled();
        for (const row of rows) {
            expect(text).toContain(row.Email);
            expect(text).toContain(row.Secret);
        }
    });

    it('scrubs all rows in one batch before serialization, with forced paths taking precedence', async () => {
        const detect = vi.spyOn(PIIProtectionEngine.prototype, 'DetectBatch');
        const result = await ExportEngine.Export(rows, { format, piiPolicy });
        const text = await content(result, format);
        expect(detect).toHaveBeenCalledTimes(1);
        expect(result.rowCount).toBe(rows.length);
        expect(text.match(/<EMAIL_ADDRESS>/g)).toHaveLength(rows.length);
        expect(text.match(/<CUSTOM:FORCED_REDACTION>/g)).toHaveLength(rows.length);
        for (const row of rows) {
            expect(text).toContain(row.Ref);
            expect(text).toContain(row.Public);
            expect(text).not.toContain(row.Email);
            expect(text).not.toContain(row.Secret);
        }
        expect(rows[0].Email).toBe('one@example.org');
    });

    it('applies defaults to factory-created exporters and preserves positional rows', async () => {
        const exporter = await ExportEngine.CreateExporterAsync(format, { piiPolicy: {} });
        const text = await content(await exporter.export([['one@example.org', 'unchanged']]), format);
        expect(text).toContain('[REDACTED_EMAIL_ADDRESS]');
        expect(text).toContain('unchanged');
        expect(text).not.toContain('one@example.org');
    });

    it('matches named paths for positional cells and preserves the array shape', async () => {
        const columns = [{ name: 'Public' }, { name: 'Secret' }];
        const text = await content(await ExportEngine.Export([['desk@example.org', 'private note']], {
            format, columns, piiPolicy,
        }), format);
        expect(text).toContain('desk@example.org');
        expect(text).toContain('<CUSTOM:FORCED_REDACTION>');
        expect(text).not.toContain('private note');
        if (format === 'json') expect(JSON.parse(text)).toEqual([['desk@example.org', '<CUSTOM:FORCED_REDACTION>']]);
    });

    it('returns no bytes on detection failure', async () => {
        vi.spyOn(PIIProtectionEngine.prototype, 'DetectBatch').mockRejectedValueOnce(new Error(rows[0].Email));
        const out = await ExportEngine.Export(rows, { format, piiPolicy });
        expect(out.success).toBe(false);
        expect(out.data).toBeUndefined();
        expect(out.error).not.toContain(rows[0].Email);
    });
});

it('retains the position of repeated column names and scrubs every occurrence', async () => {
    const columns = ['Secret', 'Public', 'Secret'].map(name => ({ name }));
    const result = await ExportEngine.toJSON([
        ['first note', 'public@example.org', 'other note'],
        ['another note', 'help@example.org', 'last note'],
    ], { columns, piiPolicy });
    const forced = '<CUSTOM:FORCED_REDACTION>';
    expect(JSON.parse(await content(result, 'json'))).toEqual([
        [forced, 'public@example.org', forced],
        [forced, 'help@example.org', forced],
    ]);
});

it('preserves the caller’s sheet boundaries while scrubbing one batch across the workbook', async () => {
    const detect = vi.spyOn(PIIProtectionEngine.prototype, 'DetectBatch');
    const sheets = rows.map((row, i) => ({ name: 'Sheet' + i, data: [row] }));
    const result = await ExportEngine.ToExcelMultiSheet(sheets, { piiPolicy });
    const text = await content(result, 'excel');
    expect(detect).toHaveBeenCalledTimes(1);
    expect(result.sheetStats?.map(sheet => sheet.rowCount)).toEqual([1, 1]);
    expect(text).toContain('<EMAIL_ADDRESS>');
    expect(text).not.toContain('one@example.org');
    expect(text).not.toContain('two@example.org');
    expect(sheets[0].data[0].Secret).toBe('private note');
});

it('uses the headers on each worksheet to resolve positional cells', async () => {
    const result = await ExportEngine.ToExcelMultiSheet([
        { name: 'First', headers: ['Secret', 'Public'], data: [['private note', 'help@example.org']] },
        { name: 'Second', headers: ['Public', 'Secret'], data: [['help@example.org', 'another private note']] },
    ], { piiPolicy });
    const text = await content(result, 'excel');
    expect(text).not.toContain('private note');
    expect(text.match(/<CUSTOM:FORCED_REDACTION>/g)).toHaveLength(2);
    expect(text.match(/help@example.org/g)).toHaveLength(2);
});

it('scrubs the selected sample, including nested values, while preserving JSON types', async () => {
    const scrub = vi.spyOn(PIIProtectionEngine.prototype, 'ScrubStructured');
    const data = rows.map(({ Email }) => ({ Contact: { Email }, Flag: true, Size: 10, Notes: null }));
    const result = await ExportEngine.toJSON(data, { piiPolicy: {}, sampling: { mode: 'bottom', count: 1 } });
    expect(scrub.mock.calls[0][0]).toEqual([data[1]]);
    expect(JSON.parse(await content(result, 'json'))).toEqual([
        { Contact: { Email: '[REDACTED_EMAIL_ADDRESS]' }, Flag: true, Size: 10, Notes: null },
    ]);
});
