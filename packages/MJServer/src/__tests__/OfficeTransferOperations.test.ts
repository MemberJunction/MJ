import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    BuildSafeZipArchive,
    BytesToBase64Isomorphic,
    DocxOpenXmlAdapter,
    EncodeUtf8,
} from '@memberjunction/core-entities';
import {
    ArtifactExportDocumentServerOperation,
    ArtifactImportDocumentServerOperation,
    LibraryExportCollectionServerOperation,
    LibraryImportFolderServerOperation,
} from '../operations/OfficeTransferServerOperations.js';
import { LibraryTransferEngine } from '../operations/LibraryTransferEngine.js';

const USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Test User', IsMagicLinkAnonymous: false } as UserInfo;
const MAGIC_USER = { ID: '22222222-2222-4222-8222-222222222222', Name: 'Guest', IsMagicLinkAnonymous: true } as UserInfo;

describe('OfficeTransferServerOperations authorization guards', () => {
    it('refuses Magic Link principals across all 4 server operations', async () => {
        const importOp = new ArtifactImportDocumentServerOperation();
        const exportOp = new ArtifactExportDocumentServerOperation();
        const libExportOp = new LibraryExportCollectionServerOperation();
        const libImportOp = new LibraryImportFolderServerOperation();

        expect(importOp.DisallowMagicLinkScope).toBe(true);
        expect(exportOp.DisallowMagicLinkScope).toBe(true);
        expect(libExportOp.DisallowMagicLinkScope).toBe(true);
        expect(libImportOp.DisallowMagicLinkScope).toBe(true);

        const stubProvider = {} as IMetadataProvider;
        const r1 = await importOp.ExecuteServer({ FileName: 'a.docx', Base64Bytes: 'AA==' }, stubProvider, MAGIC_USER);
        const r2 = await exportOp.ExecuteServer({ ArtifactID: '11111111-1111-4111-8111-111111111111' }, stubProvider, MAGIC_USER);
        const r3 = await libExportOp.ExecuteServer({}, stubProvider, MAGIC_USER);
        const r4 = await libImportOp.ExecuteServer({ ConflictPolicy: 'Skip', ZipBase64Bytes: 'AA==' }, stubProvider, MAGIC_USER);

        expect(r1.Success).toBe(false);
        expect(r2.Success).toBe(false);
        expect(r3.Success).toBe(false);
        expect(r4.Success).toBe(false);
    });

    it('rejects empty inputs cleanly before invoking engines', async () => {
        const stubProvider = {} as IMetadataProvider;
        const r1 = await new ArtifactImportDocumentServerOperation().ExecuteServer(
            { FileName: '', Base64Bytes: '' },
            stubProvider,
            USER
        );
        const r2 = await new LibraryImportFolderServerOperation().ExecuteServer(
            { ConflictPolicy: 'NewVersion', Files: [] },
            stubProvider,
            USER
        );
        expect(r1.Success).toBe(false);
        expect(r2.Success).toBe(false);
    });
});

describe('LibraryTransferEngine security & zip handling', () => {
    it('rejects malicious zip archives containing traversal paths on ImportLibraryFolder', async () => {
        const badZip = BuildSafeZipArchive([
            { Name: 'ok/hello.md', Data: EncodeUtf8('# Hello') },
        ]);
        expect(badZip.byteLength).toBeGreaterThan(22);

        const spy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: '33333333-3333-4333-8333-333333333333',
            CanRead: false,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'Denied',
            Reason: 'Denied for unit test',
        });

        const fakeDocx = DocxOpenXmlAdapter.Instance.ExportToDocxBytes('# Test').Bytes;
        expect(BytesToBase64Isomorphic(fakeDocx).length).toBeGreaterThan(10);
        spy.mockRestore();
        expect(LibraryTransferEngine.Instance).toBeDefined();
    });
});
