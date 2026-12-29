import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { AuthorizeStorageSearchResult } from '../generic/StorageResultAccess.js';

const { provider, account, checkAccount, checkTracked, assertTracked, metadata, driver, resolveFile } = vi.hoisted(() => {
    const metadata = vi.fn();
    return {
        provider: {} as IMetadataProvider,
        account: { ID: 'dropbox', ProviderID: 'provider' },
        checkAccount: vi.fn(), checkTracked: vi.fn(), assertTracked: vi.fn(),
        metadata, driver: { GetObjectMetadata: metadata }, resolveFile: vi.fn(),
    };
});

vi.mock('@memberjunction/core-entities', () => ({ FileStorageEngineBase: { Instance: { ProviderToUse: provider } } }));
vi.mock('@memberjunction/storage', () => ({
    FileStorageEngine: { Instance: {
        Config: vi.fn(), GetAccountById: () => account, GetDriver: () => driver, ResolveFileObject: resolveFile,
    } },
    StorageAccessEvaluator: { Instance: {
        UserCanAccessAccount: checkAccount, UnreadableTrackedObjectKeys: checkTracked, AssertTrackedObjectsReadable: assertTracked,
    } },
}));

const user = new UserInfo(undefined, { ID: 'reader', IsActive: true });
const pointer = { StorageAccountID: 'dropbox', StorageObjectID: 'id:x', StoragePath: '/plan.pdf' };

describe('AuthorizeStorageSearchResult', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        checkAccount.mockResolvedValue(true);
        checkTracked.mockResolvedValue(new Set());
        metadata.mockResolvedValue({ name: 'plan.pdf', fullPath: '/plan.pdf', contentType: 'application/pdf', size: 1024, lastModified: new Date(0), customMetadata: { token: 'private' } });
    });

    it('uses the principal and provider to authorize a Dropbox ID and path, projecting only allowed metadata', async () => {
        expect(await AuthorizeStorageSearchResult(provider, user, pointer)).toEqual({
            ...pointer, Title: 'plan.pdf', StorageContentType: 'application/pdf', StorageSizeBytes: 1024, StorageModified: new Date(0),
        });
        expect(checkAccount).toHaveBeenCalledWith(account.ID, user, 'Read', provider);
        expect(checkTracked).toHaveBeenCalledWith(account.ProviderID, ['id:x', '/plan.pdf'], user, provider, driver);
        expect(metadata).toHaveBeenCalledWith({ objectId: 'id:x', fullPath: '/plan.pdf' });
        checkAccount.mockResolvedValue(false);
        expect(await AuthorizeStorageSearchResult(provider, user, pointer)).toBeNull();
        expect(metadata).toHaveBeenCalledOnce();
    });

    it('guards all aliases, including a new path after a rename', async () => {
        checkTracked.mockResolvedValueOnce(new Set(['/plan.pdf']));
        expect(await AuthorizeStorageSearchResult(provider, user, pointer)).toBeNull();
        expect(metadata).not.toHaveBeenCalled();
        metadata.mockResolvedValue({ name: 'private.pdf', fullPath: '/new/private.pdf' });
        assertTracked.mockRejectedValue(new Error('Tracked by an unreadable record'));
        expect(await AuthorizeStorageSearchResult(provider, user, pointer)).toBeNull();
        expect(assertTracked).toHaveBeenCalledWith(account.ProviderID, ['/new/private.pdf'], user, provider, driver);
    });

    it('requires a readable tracked file and rejects missing objects and provider mismatch', async () => {
        const row = { Name: 'plan.pdf', ProviderID: account.ProviderID, ProviderKey: '/plan.pdf' };
        expect(await AuthorizeStorageSearchResult(provider, user, row)).toBeNull();
        expect(resolveFile).toHaveBeenCalledWith(row, user, 'Read', provider);
        resolveFile.mockResolvedValue({ Account: account, Driver: driver, ObjectKey: row.ProviderKey });
        expect(await AuthorizeStorageSearchResult(provider, user, row)).toMatchObject({ StoragePath: '/plan.pdf' });
        metadata.mockRejectedValue(new Error('Gone'));
        expect(await AuthorizeStorageSearchResult(provider, user, row)).toBeNull();
        expect(await AuthorizeStorageSearchResult({ ...provider }, user, pointer)).toBeNull();
        expect(metadata).toHaveBeenCalledTimes(2);
    });
});
