// @vitest-environment jsdom
import '@angular/compiler';
import { expect, it, vi } from 'vitest';
import { ExtractSafeZipArchive, SerializeDocumentBlock, type DocxExportOptions, type DocumentBlockSpec } from '@memberjunction/artifacts-core';
import { DocumentImportExportService } from '../lib/services/document-import-export.service';

const service = new DocumentImportExportService();
const data: DocumentBlockSpec = {
    Kind: 'EntityView', Mode: 'Frozen', BlockID: 'block', DisplayMode: 'chart',
    FrozenSnapshot: {
        FrozenByUserID: 'owner', FrozenByUserName: 'Owner', FrozenAt: '2026-01-01', SecurityWarningAcknowledged: true,
        Columns: [{ Name: 'Cost', DisplayName: 'Cost' }], Rows: [{ Cost: 'PRIVATE_HISTORY' }], TotalRowCount: 1,
    },
};
const frozen = SerializeDocumentBlock(data);
const malformed = ':::mj-block\nPRIVATE_HISTORY';
const render = (md: string, options: DocxExportOptions) => service.ConvertMarkdownToDocxBytes(md, 'History', options);
const xml = (bytes: Uint8Array) => [...ExtractSafeZipArchive(bytes).values()].map(part => new TextDecoder().decode(part)).join('');

it.each(['original', 'proposed', 'comment', 'malformed'])('checks %s before tracked differences or comments', async location => {
    const options: DocxExportOptions = {
        ExportMode: 'markup',
        Suggestions: [{
            SuggestionID: 's', BlockID: 'text', AuthorName: 'Editor', CreatedAt: '2026-01-01', Status: 'Pending', Rationale: '',
            OriginalMarkdown: location === 'original' ? frozen : 'Safe',
            ProposedMarkdown: location === 'proposed' ? frozen : 'Edited',
        }],
        AnchoredThreads: [{
            ConversationID: 't', AnchorKey: '', AnchorLabel: '', QuotedText: 'Safe', Status: 'Open', AgentMode: 'comment',
            CreatedAt: '2026-01-01', Messages: [{
                DetailID: 'd', UserName: 'User', Role: 'User', CreatedAt: '2026-01-01', Mentions: [],
                Message: location === 'comment' ? frozen : location === 'malformed' ? malformed : 'Public',
            }],
        }],
    };
    await expect(render('Safe', { ...options, Strict: true })).rejects.toThrow(/preflight/i);
    const output = xml(await render('Safe', options));
    expect(output).not.toContain('PRIVATE_HISTORY');
    expect(output).toMatch(/unverified|withheld/i);
});

it.each([malformed, malformed + '\n:::', ':::mj-block\n{"Kind":"SavedQuery","FrozenSnapshot":"PRIVATE_HISTORY"}\n:::'])(
    'never places malformed directive text in Word or metadata', async md => {
        await expect(render(md, { Strict: true })).rejects.toThrow(/malformed/i);
        const output = xml(await render(md, {}));
        expect(output).not.toContain('PRIVATE_HISTORY');
        expect(output).toContain('withheld');
    },
);

it('rejects a cached execution when the current reader is denied the snapshot', async () => {
    const project = vi.fn(() => ({ Allowed: false, Snapshot: null, Columns: [], Rows: [] }));
    const rasterize = vi.fn(async () => null);
    const options: DocxExportOptions = {
        VerifyFrozenSnapshot: () => true, ProjectFrozenSnapshot: project, RasterizeBlockToPng: rasterize,
        LiveBlockResults: new Map([['block', {
            BlockID: 'block', Kind: data.Kind, Mode: 'Live', Success: true, Columns: data.FrozenSnapshot!.Columns,
            Rows: [{ Cost: 'CACHED_VALUE' }], TotalRowCount: 1,
        }]]),
    };
    await expect(render(frozen, { ...options, Strict: true })).rejects.toThrow(/denied/i);
    const output = xml(await render(frozen, options));
    expect(output).not.toMatch(/CACHED_VALUE|PRIVATE_HISTORY/);
    expect(project).toHaveBeenCalledTimes(2);
    expect(rasterize).not.toHaveBeenCalled();
});

it('uses one reader projection across the body, both revision sides and comment text in each export', async () => {
    const verify = vi.fn(() => true);
    const project = vi.fn(() => ({
        Allowed: true, Snapshot: null, Columns: data.FrozenSnapshot!.Columns, Rows: [{ Cost: 'Approved' }],
    }));
    const options: DocxExportOptions = {
        ExportMode: 'markup', VerifyFrozenSnapshot: verify, ProjectFrozenSnapshot: project,
        Suggestions: [{
            SuggestionID: 's', BlockID: 'block', AuthorName: 'Editor', CreatedAt: '2026-01-01', Status: 'Pending',
            Rationale: '', OriginalMarkdown: frozen, ProposedMarkdown: frozen,
        }],
        AnchoredThreads: [{
            ConversationID: 't', AnchorKey: '', AnchorLabel: '', QuotedText: 'Safe', Status: 'Open', AgentMode: 'comment',
            CreatedAt: '2026-01-01', Messages: [{
                DetailID: 'd', UserName: 'User', Role: 'User', CreatedAt: '2026-01-01', Mentions: [], Message: frozen,
            }],
        }],
    };
    const output = xml(await render(frozen, options));
    expect(output).not.toContain('PRIVATE_HISTORY');
    expect(output).toContain('Approved');
    expect(verify).toHaveBeenCalledOnce();
    expect(project).toHaveBeenCalledOnce();
});
