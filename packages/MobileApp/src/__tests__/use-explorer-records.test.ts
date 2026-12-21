import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-router', () => ({
    useFocusEffect: () => undefined,
}));
vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({ status: 'ready' }),
}));
vi.mock('@/hooks/useEntityChange', () => ({
    useEntityChange: () => undefined,
}));

import {
    DEFAULT_ENTITY_SEARCH_DEBOUNCE_MS,
    EntityRecordsRequestGuard,
} from '@/hooks/useExplorer';

describe('P1-5 EntityRecordsRequestGuard async race & cross-query loadMore protection', () => {
    it('defines a non-zero search debounce interval', () => {
        expect(DEFAULT_ENTITY_SEARCH_DEBOUNCE_MS).toBeGreaterThan(0);
    });

    it('drops stale out-of-order refresh responses when a newer search epoch starts', () => {
        const guard = new EntityRecordsRequestGuard();
        const epoch1 = guard.NextEpoch();
        const epoch2 = guard.NextEpoch();

        expect(guard.IsCurrent(epoch1)).toBe(false);
        expect(guard.IsCurrent(epoch2)).toBe(true);
    });

    it('invalidates an in-flight loadMore captured from an earlier query when refresh advances the epoch', () => {
        const guard = new EntityRecordsRequestGuard();
        const query1Epoch = guard.NextEpoch();

        // loadMore captures CurrentEpoch while query 1 is active:
        const loadMoreToken = guard.CurrentEpoch;
        expect(guard.IsCurrent(loadMoreToken)).toBe(true);
        expect(loadMoreToken).toBe(query1Epoch);

        // User changes search string -> refresh starts query 2:
        const query2Epoch = guard.NextEpoch();
        expect(guard.IsCurrent(loadMoreToken)).toBe(false);
        expect(guard.IsCurrent(query2Epoch)).toBe(true);
    });
});
