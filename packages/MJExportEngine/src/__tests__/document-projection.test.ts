import { describe, expect, it, vi } from 'vitest';
import {
    DocumentBlockSourceFingerprint, ExtractSafeZipArchive, ParseDocumentBlocks, RunDocumentExportPreflight, SerializeDocumentBlock,
    type DocumentBlockSpec, type DocumentBlockExecutionResult, type DocumentExportDataOptions,
} from '@memberjunction/artifacts-core';
import { CleanMarkdownForExport } from '../markdown-export';
import { ConvertMarkdownToPrintableHtml } from '../markdown-to-printable-html';
import { ConvertMarkdownToDocxBytes } from '../markdown-to-docx';

const block: DocumentBlockSpec = { BlockID: 'sales', Kind: 'SavedQuery', Mode: 'Live', QueryID: 'q' };
const result: DocumentBlockExecutionResult = {
    ...block, Success: true, Columns: [{ Name: 'Net', DisplayName: 'Net' }],
    Rows: [{ Net: 'SECRET_41' }, { Net: 7 }], TotalRowCount: 357,
};
const options = { LiveBlockResults: new Map([[block.BlockID, result]]) };
const frozen: DocumentBlockSpec = {
    BlockID: 'sales', Kind: 'EntityView', Mode: 'Frozen', EntityName: 'Sales',
    FrozenSnapshot: { FrozenAt: '2026-01-01', FrozenByUserID: 'owner', FrozenByUserName: 'Owner',
        SecurityWarningAcknowledged: true, Columns: result.Columns, Rows: result.Rows, TotalRowCount: 2 },
};
const writers = {
    Markdown: async (md: string, data: DocumentExportDataOptions) => CleanMarkdownForExport(md, data),
    HTML: (md: string, data: DocumentExportDataOptions) => ConvertMarkdownToPrintableHtml(md, 'Title', data),
    DOCX: async (md: string, data: DocumentExportDataOptions) => {
        const zip = ExtractSafeZipArchive(await ConvertMarkdownToDocxBytes(md, 'Title', data));
        return [...zip.values()].map(bytes => new TextDecoder().decode(bytes)).join('');
    },
};

it('binds results to source settings and nested parameters independently of object key order and display title', () => {
    const query = { ...block, Parameters: { Range: { Start: 1, End: 2 }, Year: 2026 } };
    const bound = { ...result, DescriptorFingerprint: DocumentBlockSourceFingerprint(query), TotalRowCount: 2 };
    const strict = { Strict: true, LiveBlockResults: new Map([[block.BlockID, bound]]) };
    const check = (spec: DocumentBlockSpec) => RunDocumentExportPreflight(SerializeDocumentBlock(spec), strict);
    expect(check({ ...query, Title: 'New title', Parameters: { Year: 2026, Range: { End: 2, Start: 1 } } }).Passed).toBe(true);
    expect(check({ ...query, Parameters: { ...query.Parameters, Range: { End: 3, Start: 1 } } }).StrictFailed).toBe(true);
    expect(check({ ...query, QueryID: 'other' }).StrictFailed).toBe(true);
    expect(check({ ...query, MaxRows: 1 }).StrictFailed).toBe(true);
});

for (const [name, write] of Object.entries(writers)) describe(name, () => {
    it.each(['{"Kind":"EntityView","FrozenSnapshot":"SECRET_41"}\n:::', 'SECRET_41 invalid\n:::', 'SECRET_41'])(
        'rejects or completely redacts malformed content %s', async body => {
            const md = 'Before\n:::mj-block\n' + body;
            const segment = ParseDocumentBlocks(md).at(-1);
            expect(segment).toMatchObject({ Type: 'malformed_mj_block', StartLine: 2, EndLine: md.split('\n').length });
            expect(RunDocumentExportPreflight(md, { Strict: true })).toMatchObject({ StrictFailed: true, Passed: false, ErrorCount: 1 });
            await expect(write(md, { Strict: true })).rejects.toThrow(/malformed/i);
            const output = await write(md, {});
            expect(output).not.toContain('SECRET_41');
            expect(output).toMatch(/withheld/i);
        },
    );

    it('blocks same-ID Orders results for an Invoices view, even outside strict mode', async () => {
        const spec: DocumentBlockSpec = { BlockID: 'table', Kind: 'EntityView', Mode: 'Live', EntityName: 'Invoices' };
        const md = SerializeDocumentBlock(spec);
        const orders = { ...spec, EntityName: 'Orders', Success: true, Columns: result.Columns, Rows: result.Rows, TotalRowCount: 2 };
        const data = { LiveBlockResults: new Map([[spec.BlockID, orders]]) };
        const strict = { ...data, Strict: true };
        expect(RunDocumentExportPreflight(md, strict).Issues).toContainEqual(expect.objectContaining({ Code: 'mismatched_block_result' }));
        await expect(write(md, strict)).rejects.toThrow(/different block/);
        expect(await write(md, data)).not.toContain('SECRET_41');
        const unbound = { ...orders, EntityName: undefined };
        await expect(write(md, { Strict: true, LiveBlockResults: new Map([[spec.BlockID, unbound]]) })).rejects.toThrow(/different block/);
    });

    it('enforces strict samples and duplicate IDs with row counts on opt-in', async () => {
        const md = SerializeDocumentBlock(block);
        await expect(write(md, { ...options, Strict: true })).rejects.toThrow(/2 of 357/);
        for (const Strict of [true, false]) {
            expect(await write(md, { ...options, Strict, AllowSampledData: Strict })).toContain('2 of 357');
        }
        const dup = md + '\n' + SerializeDocumentBlock({ ...block, Kind: 'EntityView' });
        await expect(write(dup, { ...options, Strict: true, AllowSampledData: true })).rejects.toThrow(/duplicate block/i);
        expect(await write(dup, options)).not.toContain('SECRET_41');
    });

    it('verifies and projects frozen data once per export, ignoring a successful cached live result', async () => {
        const md = SerializeDocumentBlock(frozen);
        const verify = vi.fn(() => true);
        const project = vi.fn(() => ({ Allowed: false, Snapshot: null, Columns: [], Rows: [] }));
        const denied = { ...options, VerifyFrozenSnapshot: verify, ProjectFrozenSnapshot: project };
        await expect(write(md, { ...denied, Strict: true })).rejects.toThrow(/denied/i);
        expect(await write(md, denied)).not.toContain('SECRET_41');
        expect(project).toHaveBeenCalledTimes(2);
        expect(verify).toHaveBeenCalledTimes(2);
        const allowed = vi.fn(() => ({ Allowed: true, Snapshot: null, Columns: result.Columns, Rows: [{ Net: 'Visible' }, { Net: 1 }] }));
        const output = await write(md, { ...denied, Strict: true, ProjectFrozenSnapshot: allowed });
        expect(output).toContain('Visible');
        expect(output).not.toContain('SECRET_41');
        expect(allowed).toHaveBeenCalledOnce();
    });
});

it.each(['~~~', String.fromCharCode(96).repeat(3)])('preserves fenced %s examples', fence => {
    const example = [fence + 'md', ':::mj-block', 'example', ':::', fence].join('\n');
    expect(CleanMarkdownForExport(example, { Strict: true })).toBe(example);
});
