import { describe, it, expect } from 'vitest';
import { SyncProgressAggregator } from '../SyncProgressAggregator.js';
import type { SyncProgress, SyncProgressSnapshot } from '../types.js';

function emptySnapshot(): SyncProgressSnapshot {
    return {
        StartedAt: new Date(0),
        CurrentEntity: '',
        EntityMapsTotal: 0,
        EntityMapsCompleted: 0,
        RecordsProcessed: 0,
        RecordsCreated: 0,
        RecordsUpdated: 0,
        RecordsDeleted: 0,
        RecordsErrored: 0,
        RecordsSkipped: 0,
        TriggerType: 'Manual',
    };
}

describe('SyncProgressAggregator', () => {
    it('never increments EntityMapsCompleted when a higher-index map starts before earlier maps finish (P2)', () => {
        const agg = new SyncProgressAggregator(20);
        const snap = emptySnapshot();

        agg.Apply({
            EntityMapIndex: 19,
            TotalEntityMaps: 20,
            RecordsProcessedInCurrentMap: 100,
            TotalRecordsInCurrentMap: 1000,
            PercentComplete: 95,
            EntityMapID: 'em-19',
            EntityName: 'orders',
            RecordsCreatedInCurrentMap: 100,
        });
        agg.WriteInto(snap);

        expect(snap.EntityMapsTotal).toBe(20);
        expect(snap.EntityMapsCompleted).toBe(0);
        expect(snap.RecordsProcessed).toBe(100);
        expect(snap.RecordsCreated).toBe(100);
        expect(snap.CurrentEntity).toBe('orders');
    });

    it('sums RecordsProcessed and outcomes across concurrent maps rather than taking Math.max (P1/P3)', () => {
        const agg = new SyncProgressAggregator(4);
        const snap = emptySnapshot();

        for (let i = 0; i < 4; i++) {
            agg.Apply({
                EntityMapIndex: i,
                TotalEntityMaps: 4,
                RecordsProcessedInCurrentMap: 1000,
                TotalRecordsInCurrentMap: 5000,
                PercentComplete: 20,
                EntityMapID: `em-${i}`,
                EntityName: `table_${i}`,
                Phase: 'Pull',
                RecordsCreatedInCurrentMap: 600,
                RecordsUpdatedInCurrentMap: 300,
                RecordsSkippedInCurrentMap: 90,
                RecordsDeletedInCurrentMap: 5,
                RecordsErroredInCurrentMap: 5,
            });
        }
        agg.WriteInto(snap);

        expect(snap.RecordsProcessed).toBe(4000);
        expect(snap.RecordsCreated).toBe(2400);
        expect(snap.RecordsUpdated).toBe(1200);
        expect(snap.RecordsSkipped).toBe(360);
        expect(snap.RecordsDeleted).toBe(20);
        expect(snap.RecordsErrored).toBe(20);
        expect(snap.EntityMapsCompleted).toBe(0);
        expect(snap.CurrentEntity).toBe('table_0, table_1 (+2 more)');
    });

    it('accumulates bidirectional Pull and Push phases independently under the same EntityMapID', () => {
        const agg = new SyncProgressAggregator(2);
        const snap = emptySnapshot();

        // Pull processes 1,000 records
        agg.Apply({
            EntityMapIndex: 0,
            TotalEntityMaps: 2,
            RecordsProcessedInCurrentMap: 1000,
            TotalRecordsInCurrentMap: 1000,
            PercentComplete: 50,
            EntityMapID: 'em-bi',
            EntityName: 'contacts',
            Phase: 'Pull',
            RecordsCreatedInCurrentMap: 800,
            RecordsUpdatedInCurrentMap: 200,
        });
        // Push processes 50 records (smaller than Pull's 1,000 — must ADD, not Math.max!)
        agg.Apply({
            EntityMapIndex: 0,
            TotalEntityMaps: 2,
            RecordsProcessedInCurrentMap: 50,
            TotalRecordsInCurrentMap: 50,
            PercentComplete: 50,
            EntityMapID: 'em-bi',
            EntityName: 'contacts',
            Phase: 'Push',
            RecordsCreatedInCurrentMap: 10,
            RecordsUpdatedInCurrentMap: 40,
        });
        agg.WriteInto(snap);

        expect(snap.RecordsProcessed).toBe(1050);
        expect(snap.RecordsCreated).toBe(810);
        expect(snap.RecordsUpdated).toBe(240);
        expect(snap.EntityMapsCompleted).toBe(0);

        // Final MapCompleted tick clears CurrentEntity and increments EntityMapsCompleted once
        agg.Apply({
            EntityMapIndex: 0,
            TotalEntityMaps: 2,
            RecordsProcessedInCurrentMap: 1050,
            TotalRecordsInCurrentMap: 1050,
            PercentComplete: 50,
            EntityMapID: 'em-bi',
            EntityName: 'contacts',
            RecordsCreatedInCurrentMap: 810,
            RecordsUpdatedInCurrentMap: 240,
            MapCompleted: true,
        });
        agg.WriteInto(snap);

        expect(snap.RecordsProcessed).toBe(1050);
        expect(snap.EntityMapsCompleted).toBe(1);
        expect(snap.CurrentEntity).toBe('');
    });

    it('counts 0-row tables as completed on MapCompleted=true and preserves seeded prior maps', () => {
        const agg = new SyncProgressAggregator(3, [
            { entityMapID: 'em-prior', entityName: 'prior_table', processed: 500, created: 400, updated: 100, deleted: 0, skipped: 0, errored: 0 },
        ]);
        const snap = emptySnapshot();

        agg.Apply({
            EntityMapIndex: 0,
            TotalEntityMaps: 2, // remaining maps count passed by resume — totalMaps must stay 3!
            RecordsProcessedInCurrentMap: 0,
            TotalRecordsInCurrentMap: 0,
            PercentComplete: 50,
            EntityMapID: 'em-empty',
            EntityName: 'empty_table',
            MapCompleted: true,
        });
        agg.WriteInto(snap);

        expect(snap.EntityMapsTotal).toBe(3);
        expect(snap.EntityMapsCompleted).toBe(2);
        expect(snap.RecordsProcessed).toBe(500);
        expect(snap.RecordsCreated).toBe(400);
        expect(snap.RecordsUpdated).toBe(100);
        expect(snap.Maps).toHaveLength(2);
    });

    it('caps serialized Maps array at maxSerializedMaps while keeping exact aggregate totals', () => {
        const agg = new SyncProgressAggregator(5);
        const snap = emptySnapshot();
        for (let i = 0; i < 5; i++) {
            agg.Apply({
                EntityMapIndex: i,
                TotalEntityMaps: 5,
                RecordsProcessedInCurrentMap: 10,
                TotalRecordsInCurrentMap: 10,
                PercentComplete: 100,
                EntityMapID: `em-${i}`,
                EntityName: `t_${i}`,
                MapCompleted: true,
            } as SyncProgress);
        }
        agg.WriteInto(snap, 2);
        expect(snap.RecordsProcessed).toBe(50);
        expect(snap.EntityMapsCompleted).toBe(5);
        expect(snap.Maps).toHaveLength(2);
    });
});
