import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { LocalJsonCommunicationProvider } from '../LocalJsonCommunicationProvider';

describe('LocalJsonCommunicationProvider — CreateFolder & Batch Organization', () => {
    let tmpDir: string;
    let provider: LocalJsonCommunicationProvider;
    const mailbox = 'alex@example.com';

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-local-comm-org-'));
        provider = new LocalJsonCommunicationProvider(tmpDir);
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('declares CreateFolder and MoveMessage in getSupportedOperations()', () => {
        const ops = provider.getSupportedOperations();
        expect(ops).toContain('CreateFolder');
        expect(ops).toContain('MoveMessage');
    });

    it('creates folders idempotently, lists them, and batch-moves messages with CreateFolderIfMissing', async () => {
        const created = await provider.CreateFolder({
            FolderName: 'Low Priority',
            MailboxEmail: mailbox,
            IfNotExists: true,
        });
        expect(created.Success).toBe(true);
        expect(created.AlreadyExisted).toBe(false);
        expect(created.Folder?.Name).toBe('Low Priority');

        const dup = await provider.CreateFolder({
            FolderName: 'low priority',
            MailboxEmail: mailbox,
            IfNotExists: true,
        });
        expect(dup.Success).toBe(true);
        expect(dup.AlreadyExisted).toBe(true);

        const list = await provider.ListFolders({ ContextData: { Email: mailbox } });
        expect(list.Success).toBe(true);
        expect((list.Folders ?? []).some((f) => f.Name === 'Low Priority')).toBe(true);

        const msgs = await provider.GetMessages({ Identifier: mailbox, NumMessages: 10 });
        expect(msgs.Success).toBe(true);
        const ids = msgs.Messages.slice(0, 2).map((m) => m.ExternalSystemRecordID ?? '');
        expect(ids.length).toBe(2);

        const moveRes = await provider.MoveMessage({
            MessageIDs: ids,
            DestinationFolderName: 'Triage/Newsletters',
            CreateFolderIfMissing: true,
            ContextData: { Email: mailbox },
        });
        expect(moveRes.Success).toBe(true);
        expect(moveRes.MovedCount).toBe(2);
        expect(moveRes.DestinationFolder?.Name).toBe('Triage/Newsletters');

        const missingRes = await provider.MoveMessage({
            MessageID: ids[0],
            DestinationFolderName: 'DoesNotExist',
            CreateFolderIfMissing: false,
            ContextData: { Email: mailbox },
        });
        expect(missingRes.Success).toBe(false);
        expect(missingRes.StructuredError?.Code).toBe('FOLDER_NOT_FOUND');

        const archiveRes = await provider.ArchiveMessage({
            MessageIDs: ids,
            ContextData: { Email: mailbox },
        });
        expect(archiveRes.Success).toBe(true);
        expect(archiveRes.ArchivedCount).toBe(2);

        const trashRes = await provider.DeleteMessage({
            MessageIDs: ids,
            PermanentDelete: false,
            ContextData: { Email: mailbox },
        });
        expect(trashRes.Success).toBe(true);
        expect(trashRes.DeletedCount).toBe(2);
    });
});
