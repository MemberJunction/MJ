import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { FileStorageEngineBase, type MJFileEntity } from '@memberjunction/core-entities';
import { FileStorageEngine, StorageAccessEvaluator } from '@memberjunction/storage';

/** Server-derived storage coordinates from a search hit or a previously stored pointer. */
export interface SearchStorageObject {
    readonly StorageAccountID: string;
    readonly StorageObjectID: string | null;
    readonly StoragePath: string | null;
}

/**
 * Recheck a search target against current account and tracked-record grants, including
 * the path returned by the driver after a rename. Never return provider URLs or credentials.
 * Callers passing a tracked MJ: Files row must load that row as the reader first.
 */
export async function AuthorizeStorageSearchResult(
    provider: IMetadataProvider,
    user: UserInfo,
    target: SearchStorageObject | Pick<MJFileEntity, 'ProviderID' | 'ProviderKey' | 'Name'>,
): Promise<(SearchStorageObject & { Title: string; StorageContentType: string; StorageSizeBytes?: number; StorageModified?: Date }) | null> {
    if (!user?.ID || !user.IsActive) return null;
    try {
        const storage = FileStorageEngine.Instance;
        const evaluator = StorageAccessEvaluator.Instance;
        await storage.Config(false, user, provider);
        if (FileStorageEngineBase.Instance.ProviderToUse !== provider) return null;

        const tracked = 'ProviderID' in target ? await storage.ResolveFileObject(target, user, 'Read', provider) : null;
        const location = 'StorageAccountID' in target ? target : tracked && {
            StorageAccountID: tracked.Account.ID, StorageObjectID: null, StoragePath: tracked.ObjectKey,
        };
        if (!location) return null;
        const { StorageAccountID, StorageObjectID, StoragePath } = location;
        const keys = [StorageObjectID, StoragePath].filter((key): key is string => !!key);
        if (!keys.length || !await evaluator.UserCanAccessAccount(StorageAccountID, user, 'Read', provider)) return null;
        const account = storage.GetAccountById(StorageAccountID);
        if (!account?.ProviderID) return null;
        const driver = tracked?.Driver ?? await storage.GetDriver(account.ID, user);
        const denied = await evaluator.UnreadableTrackedObjectKeys(account.ProviderID, keys, user, provider, driver);
        if (denied.size) return null;
        const metadata = await driver.GetObjectMetadata({ objectId: StorageObjectID ?? undefined, fullPath: StoragePath ?? undefined });
        if (!metadata?.name || metadata.isDirectory || !metadata.fullPath ||
            /:\/\/|[?#\u0000-\u001f]/u.test(metadata.fullPath)) return null;
        if (!keys.includes(metadata.fullPath)) {
            await evaluator.AssertTrackedObjectsReadable(account.ProviderID, [metadata.fullPath], user, provider, driver);
        }
        return {
            StorageAccountID: account.ID, StorageObjectID, StoragePath: metadata.fullPath,
            Title: metadata.name, StorageContentType: metadata.contentType,
            StorageSizeBytes: Number.isSafeInteger(metadata.size) && metadata.size >= 0 ? metadata.size : undefined,
            StorageModified: metadata.lastModified,
        };
    } catch {
        // Revoked accounts, unresolvable drivers and missing objects are indistinguishable.
        return null;
    }
}
