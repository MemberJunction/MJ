import { createHash } from 'node:crypto';
import type { MJFileEntity } from '@memberjunction/core-entities';

/** Bind the underlying storage reference without disclosing provider details in public data. */
export function StorageIdentity(file: Pick<MJFileEntity, 'ProviderID' | 'ProviderKey' | 'ContentType' | '__mj_UpdatedAt'>, accountID: string): string {
    return createHash('sha256').update(JSON.stringify([accountID, file.ProviderID, file.ProviderKey, file.ContentType, file.__mj_UpdatedAt])).digest('hex');
}
