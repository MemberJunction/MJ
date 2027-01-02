import { describe, expect, it } from 'vitest';
import { RLSSessionContext, UserInfo } from '@memberjunction/core';
import { NodeAsyncRLSIdentityTracker } from '@memberjunction/generic-database-provider';
import { SQLServerDataProvider } from '../SQLServerDataProvider.js';
import type sql from 'mssql';

describe('F-27: SQLServerDataProvider _sqlQueue preserves enqueue-time RLSSessionContext ALS identity', () => {
    it('does not bleed systemUser ALS context from queued item A into queued item B', async () => {
        RLSSessionContext.Instance.SetTracker(new NodeAsyncRLSIdentityTracker());

        const provider = new SQLServerDataProvider();
        const systemUser = new UserInfo(null, {
            ID: '00000000-0000-0000-0000-000000000001',
            Name: 'System',
            Email: 'system@example.com',
            Type: 'Owner',
        });
        const alice = new UserInfo(null, {
            ID: '11111111-1111-1111-1111-111111111111',
            Name: 'Alice',
            Email: 'alice@example.com',
            Type: 'User',
        });

        const fakeTx = {} as sql.Transaction;
        const enqueueAction = (
            provider as unknown as {
                enqueueTransactionAction: (
                    desc: string,
                    handle: sql.Transaction,
                    run: () => Promise<void>
                ) => Promise<void>;
            }
        ).enqueueTransactionAction.bind(provider);

        let releaseA!: () => void;
        const gateA = new Promise<void>(resolve => {
            releaseA = resolve;
        });

        const observed: Array<{ item: string; ambientUserId: string | null }> = [];

        const promiseA = RLSSessionContext.Instance.RunWithUser(systemUser, () =>
            enqueueAction('itemA', fakeTx, async () => {
                observed.push({ item: 'A', ambientUserId: RLSSessionContext.Instance.GetAmbientUser()?.ID ?? null });
                await gateA;
            })
        );

        // Enqueue B while A is still in flight so B buffers inside RxJS concatMap and drains
        // inside A's continuation. B MUST see Alice's ALS identity, never System's.
        const promiseB = RLSSessionContext.Instance.RunWithUser(alice, () =>
            enqueueAction('itemB', fakeTx, async () => {
                observed.push({ item: 'B', ambientUserId: RLSSessionContext.Instance.GetAmbientUser()?.ID ?? null });
            })
        );

        releaseA();
        await Promise.all([promiseA, promiseB]);

        expect(observed).toEqual([
            { item: 'A', ambientUserId: systemUser.ID },
            { item: 'B', ambientUserId: alice.ID },
        ]);
    });
});
