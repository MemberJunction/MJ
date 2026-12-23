import { EntityInfo, EntityPermissionType, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserCacheKeySegment } from '@memberjunction/global';

/** Key of the read that all callers share who read every row. A user's own key starts with `u:`. */
const EVERY_ROW_KEY = 'every-row';

/** Whether row-level security hides no row of `entity` from `user`. A call without a user is the system's own. */
export function ReadsEveryRow(entity: EntityInfo, user?: UserInfo): boolean {
    return !user || entity.UserExemptFromRowLevelSecurity(user, EntityPermissionType.Read);
}

/**
 * Lets callers that get the same rows of an entity share one running read, per provider. Callers that
 * read every row share one. Any other user shares only with themselves, and a user without an ID with nobody.
 */
export class SharedUserReads<T> {
    private running = new WeakMap<IMetadataProvider, Map<string, Promise<T>>>();

    /** Returns the running read that this user may share, or starts `read`. */
    public Run(provider: IMetadataProvider, entity: EntityInfo, user: UserInfo | undefined, read: () => Promise<T>): Promise<T> {
        const key = ReadsEveryRow(entity, user) ? EVERY_ROW_KEY : UserCacheKeySegment(user?.ID);
        if (key === null) {
            return read();
        }
        const reads = this.readsOf(provider);
        const running = reads.get(key);
        if (running) {
            return running;
        }
        const started = read().finally(() => reads.delete(key));
        reads.set(key, started);
        return started;
    }

    /** Makes the next call of every user start a new read. Reads that run now still answer their callers. */
    public Reset(): void {
        this.running = new WeakMap();
    }

    private readsOf(provider: IMetadataProvider): Map<string, Promise<T>> {
        let reads = this.running.get(provider);
        if (!reads) {
            reads = new Map();
            this.running.set(provider, reads);
        }
        return reads;
    }
}
