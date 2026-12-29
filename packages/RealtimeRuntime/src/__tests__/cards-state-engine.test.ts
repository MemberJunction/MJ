import { describe, it, expect } from 'vitest';
import { CanonicalCardEntityLinkKey } from '@memberjunction/ai-core-plus';
import { CardsChannelStateEngine } from '../channels/cards-state-engine';

describe('CardsChannelStateEngine', () => {
    it('emits reactive active card updates sorted pinned-first, newest-first', () => {
        let clock = 1000;
        const engine = new CardsChannelStateEngine({ Now: () => (clock += 100) });
        const snapshots: string[][] = [];
        const sub = engine.ActiveCards$.subscribe((cards) => snapshots.push(cards.map((c) => c.ID)));

        engine.ShowCard({ ID: 'c1', Title: 'First' });
        engine.ShowCard({ ID: 'c2', Title: 'Second' });
        engine.PinCard('c1', true);

        expect(engine.ActiveCards.map((c) => c.ID)).toEqual(['c1', 'c2']);
        expect(snapshots.at(-1)).toEqual(['c1', 'c2']);

        sub.unsubscribe();
        engine.Dispose();
    });

    it('serializes and restores state round-trip and tolerates malformed payloads', () => {
        const source = new CardsChannelStateEngine({ Now: () => 5000 });
        source.ShowCard({
            ID: 'c1',
            DedupeKey: 'k1',
            Kind: 'warning',
            Title: 'Compliance Note',
            EntityLink: { EntityName: 'MJ: Users', RecordID: 'u-1', Verified: false },
        });
        source.PinCard('c1', true);
        source.ApplyLinkVerifications(new Map([[CanonicalCardEntityLinkKey('MJ: Users', 'u-1'), true]]));

        const serialized = source.Serialize();
        const target = new CardsChannelStateEngine();
        expect(target.Restore(serialized)).toBe(true);
        expect(target.ActiveCards).toHaveLength(1);
        expect(target.ActiveCards[0].Pinned).toBe(true);
        expect(target.ActiveCards[0].EntityLink?.Verified).toBe(true);

        expect(target.Restore('{bad json')).toBe(false);
        expect(target.Restore('[]')).toBe(false);

        source.Dispose();
        target.Dispose();
    });
});
