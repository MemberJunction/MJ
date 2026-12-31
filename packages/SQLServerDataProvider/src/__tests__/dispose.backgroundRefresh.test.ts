/**
 * `Dispose()` stops background metadata refreshes before it releases anything, so a refresh armed
 * by a recent metadata write cannot run against a closed pool.
 */
import { describe, it, expect, vi } from 'vitest';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

describe('SQLServerDataProvider.Dispose', () => {
    it('waits for background refreshes to stop before closing its logging sessions and queue', async () => {
        const order: string[] = [];
        const provider = Object.create(SQLServerDataProvider.prototype) as SQLServerDataProvider;
        Object.assign(provider, {
            StopBackgroundMetadataRefreshes: vi.fn(async () => {
                await Promise.resolve();
                order.push('refreshes stopped');
            }),
            DisposeAllSqlLoggingSessions: vi.fn(async () => { order.push('logging closed'); }),
            _queueSubscription: null,
            _sqlQueue$: { complete: () => order.push('queue completed') },
        });

        await provider.Dispose();

        expect(order).toEqual(['refreshes stopped', 'logging closed', 'queue completed']);
    });
});
