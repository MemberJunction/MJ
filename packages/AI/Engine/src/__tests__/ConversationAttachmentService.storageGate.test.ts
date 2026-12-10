/**
 * ConversationAttachmentService goes from a file ID to bytes, a signed URL or a delete. The `MJ: Files` row names only a
 * storage PROVIDER, so each path resolves through `FileStorageEngine.ResolveFileObject` — the storage gate (the
 * caller's access on the account, and the tracked-file rule) — or, when the provider has no account, through the
 * tracked-file rule before the environment driver is used. These tests pin that download and URL ask for Read, delete
 * asks for Write, and a refusal reads, signs and deletes nothing (and these methods never throw).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { resolveFileObject, assertTrackedReadable, getObject, createUrl, deleteObject, createInstance } = vi.hoisted(() => ({
    resolveFileObject: vi.fn(),
    assertTrackedReadable: vi.fn(),
    getObject: vi.fn(async () => Buffer.from('bytes')),
    createUrl: vi.fn(async () => 'https://signed.example/x'),
    deleteObject: vi.fn(async () => true),
    createInstance: vi.fn(),
}));

vi.mock('@memberjunction/storage', () => ({
    FileStorageEngine: { Instance: { ResolveFileObject: resolveFileObject } },
    StorageAccessEvaluator: { Instance: { AssertTrackedObjectsReadable: assertTrackedReadable } },
    StorageObjectKeyOf: (file: { ProviderKey?: string | null; Name?: string | null }) => file.ProviderKey || file.Name || '',
    FileStorageBase: class {},
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, MJGlobal: { Instance: { ClassFactory: { CreateInstance: createInstance } } } };
});

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ConversationAttachmentService } from '../services/ConversationAttachmentService';

const caller = { ID: 'user-1', UserRoles: [] } as unknown as UserInfo;
const fileRow = {
    ID: 'file-1', ProviderID: 'prov-1', ProviderKey: 'conversation-attachments/a.png', Name: 'a.png',
    Load: async () => true, Delete: vi.fn(async () => true),
};
const storageProviderRow = { ID: 'prov-1', ServerDriverKey: 'Env Driver', Load: async () => true };
const attachmentRow = { ID: 'att-1', FileID: 'file-1', Load: async () => true, Delete: vi.fn(async () => true) };
const provider = {
    GetEntityObject: async (name: string) => {
        if (name === 'MJ: Files') return fileRow;
        if (name === 'MJ: File Storage Providers') return storageProviderRow;
        return attachmentRow;
    },
} as unknown as IMetadataProvider;
const driver = { GetObject: getObject, CreatePreAuthDownloadUrl: createUrl, DeleteObject: deleteObject };
const refusal = new Error('You do not have access to this file or it does not exist.');

/** The private delete, reached without widening the class under test. */
interface StorageDeleter {
    deleteStorageFile(fileId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<boolean>;
}

describe('ConversationAttachmentService — every storage path goes through the storage gate', () => {
    const service = new ConversationAttachmentService();
    const deleter = service as unknown as StorageDeleter;

    beforeEach(() => {
        vi.clearAllMocks();
        resolveFileObject.mockResolvedValue({ Account: { ID: 'acct-1' }, Driver: driver, ObjectKey: fileRow.ProviderKey });
        assertTrackedReadable.mockResolvedValue(undefined);
        createInstance.mockReturnValue(driver);
    });

    it('DownloadFileContent and GetDownloadUrl ask for Read, as the caller, and use the key the gate resolved', async () => {
        expect((await service.DownloadFileContent('file-1', caller, provider))?.toString()).toBe('bytes');
        expect(await service.GetDownloadUrl('file-1', caller, provider)).toBe('https://signed.example/x');
        expect(resolveFileObject.mock.calls.map(c => c[2])).toEqual(['Read', 'Read']);
        expect(resolveFileObject.mock.calls.every(c => c[1] === caller)).toBe(true);
        expect(getObject).toHaveBeenCalledWith({ fullPath: fileRow.ProviderKey });
        expect(createUrl).toHaveBeenCalledWith(fileRow.ProviderKey);
    });

    it('deleting a stored file asks for Write', async () => {
        expect(await deleter.deleteStorageFile('file-1', caller, provider)).toBe(true);
        expect(resolveFileObject.mock.calls[0][2]).toBe('Write');
        expect(deleteObject).toHaveBeenCalledWith(fileRow.ProviderKey);
    });

    it('a refusal reads, signs and deletes nothing, and does not throw', async () => {
        resolveFileObject.mockRejectedValue(refusal);
        expect(await service.DownloadFileContent('file-1', caller, provider)).toBeNull();
        expect(await service.GetDownloadUrl('file-1', caller, provider)).toBeNull();
        expect(await deleter.deleteStorageFile('file-1', caller, provider)).toBe(false);
        expect(getObject).not.toHaveBeenCalled();
        expect(createUrl).not.toHaveBeenCalled();
        expect(deleteObject).not.toHaveBeenCalled();
        expect(fileRow.Delete).not.toHaveBeenCalled();
    });

    it('keeps the attachment row when its stored file is refused', async () => {
        resolveFileObject.mockRejectedValue(refusal);
        expect(await service.DeleteAttachment('att-1', caller, provider)).toBe(false);
        expect(attachmentRow.Delete).not.toHaveBeenCalled();
    });

    it('with no account for the provider, applies the tracked-file rule before the environment driver', async () => {
        resolveFileObject.mockResolvedValue(null);
        assertTrackedReadable.mockRejectedValue(refusal);
        expect(await service.DownloadFileContent('file-1', caller, provider)).toBeNull();
        expect(await service.GetDownloadUrl('file-1', caller, provider)).toBeNull();
        expect(await deleter.deleteStorageFile('file-1', caller, provider)).toBe(false);
        expect(assertTrackedReadable).toHaveBeenCalledWith('prov-1', [fileRow.ProviderKey], caller, provider);
        expect(getObject).not.toHaveBeenCalled();
        expect(createUrl).not.toHaveBeenCalled();
        expect(deleteObject).not.toHaveBeenCalled();
    });
});
