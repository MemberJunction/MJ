/**
 * `Dispose()` stops background metadata refreshes before it closes the connection, so a refresh
 * armed by a recent metadata write cannot run against a closed pool.
 */
import { describe, it, expect, vi } from 'vitest';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider';

describe('PostgreSQLDataProvider.Dispose', () => {
    it('waits for background refreshes to stop before closing the connection', async () => {
        const order: string[] = [];
        const provider = Object.create(PostgreSQLDataProvider.prototype) as PostgreSQLDataProvider;
        Object.assign(provider, {
            StopBackgroundMetadataRefreshes: vi.fn(async () => {
                await Promise.resolve();
                order.push('refreshes stopped');
            }),
            _connectionManager: { Close: vi.fn(async () => { order.push('connection closed'); }) },
        });

        await provider.Dispose();

        expect(order).toEqual(['refreshes stopped', 'connection closed']);
    });
});
