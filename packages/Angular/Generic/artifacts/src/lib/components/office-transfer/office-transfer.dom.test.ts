import { describe, expect, it } from 'vitest';
import {
    FormatTransferByteSize,
    GetImportFormatBadge,
    SummarizeQueuedFolders,
    SummarizeQueuedFormats,
    type QueuedImportFilePreview,
} from './office-transfer.types';

function makeFile(relPath: string, size = 1024): QueuedImportFilePreview {
    const fileName = relPath.split('/').pop() ?? relPath;
    return {
        RelativePath: relPath,
        FileName: fileName,
        SizeBytes: size,
        FormatBadge: GetImportFormatBadge(fileName),
        FileRef: new File(['x'], fileName),
    };
}

describe('office-transfer UI helpers', () => {
    it('computes uppercase format badges for supported Office, ODF, and text extensions', () => {
        expect(GetImportFormatBadge('brief.docx')).toBe('DOCX');
        expect(GetImportFormatBadge('model.xlsx')).toBe('XLSX');
        expect(GetImportFormatBadge('deck.pptx')).toBe('PPTX');
        expect(GetImportFormatBadge('notes.odt')).toBe('ODT');
        expect(GetImportFormatBadge('sheet.ods')).toBe('ODS');
        expect(GetImportFormatBadge('slides.odp')).toBe('ODP');
        expect(GetImportFormatBadge('archive.zip')).toBe('ZIP');
        expect(GetImportFormatBadge('readme.md')).toBe('MD');
        expect(GetImportFormatBadge('data.csv')).toBe('CSV');
        expect(GetImportFormatBadge('unknown.bin')).toBe('FILE');
    });

    it('summarizes queued folder tree and format chips deterministically', () => {
        const files = [
            makeFile('Q4/Strategy/brief.docx', 2048),
            makeFile('Q4/Strategy/roadmap.odt', 512),
            makeFile('Q4/Finance/budget.xlsx', 4096),
            makeFile('notes.md', 256),
        ];

        const chips = SummarizeQueuedFormats(files);
        expect(chips.find((c) => c.Label === 'DOCX')?.Count).toBe(1);
        expect(chips.find((c) => c.Label === 'ODT')?.Count).toBe(1);
        expect(chips.find((c) => c.Label === 'XLSX')?.Count).toBe(1);
        expect(chips.find((c) => c.Label === 'MD')?.Count).toBe(1);

        const folders = SummarizeQueuedFolders(files);
        expect(folders).toEqual([
            { FolderPath: '(Root Collection)', FileCount: 1 },
            { FolderPath: 'Q4 / Finance', FileCount: 1 },
            { FolderPath: 'Q4 / Strategy', FileCount: 2 },
        ]);
    });

    it('formats byte counts cleanly', () => {
        expect(FormatTransferByteSize(0)).toBe('0 B');
        expect(FormatTransferByteSize(512)).toBe('512 B');
        expect(FormatTransferByteSize(2048)).toBe('2.0 KB');
        expect(FormatTransferByteSize(2 * 1024 * 1024)).toBe('2.00 MB');
    });
});
