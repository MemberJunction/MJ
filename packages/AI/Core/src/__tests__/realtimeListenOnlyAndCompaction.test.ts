import { describe, it, expect, vi } from 'vitest';
import {
    IsRealtimeOutputMode,
    MinRealtimeOutputMode,
    REALTIME_SHARED_CONFIG_KEYS,
    RealtimeConversationMemory,
    RenderRealtimeMemoryEntry,
} from '../index';

describe('Realtime OutputMode helpers', () => {
    it('validates output modes via IsRealtimeOutputMode', () => {
        expect(IsRealtimeOutputMode('audio-and-text')).toBe(true);
        expect(IsRealtimeOutputMode('listen-only')).toBe(true);
        expect(IsRealtimeOutputMode('silent')).toBe(false);
        expect(IsRealtimeOutputMode(undefined)).toBe(false);
    });

    it('narrows output mode monotonically via MinRealtimeOutputMode', () => {
        expect(MinRealtimeOutputMode()).toBe('audio-and-text');
        expect(MinRealtimeOutputMode('audio-and-text', undefined)).toBe('audio-and-text');
        expect(MinRealtimeOutputMode('audio-and-text', 'listen-only')).toBe('listen-only');
        expect(MinRealtimeOutputMode('listen-only', 'audio-and-text')).toBe('listen-only');
    });

    it('declares outputMode and listenOnly in REALTIME_SHARED_CONFIG_KEYS', () => {
        expect(REALTIME_SHARED_CONFIG_KEYS).toContain('outputMode');
        expect(REALTIME_SHARED_CONFIG_KEYS).toContain('listenOnly');
    });
});

describe('RealtimeConversationMemory speaker attribution and rolling compaction', () => {
    it('renders user entries backward-compatibly when SpeakerRole and SpeakerLabel are omitted', () => {
        const rendered = RenderRealtimeMemoryEntry({
            Kind: 'user',
            Text: 'Let us check Q3 renewals.',
        });
        expect(rendered).toBe('Let us check Q3 renewals.');
    });

    it('renders speaker-attributed user entries with role defaults or explicit speaker label', () => {
        expect(
            RenderRealtimeMemoryEntry({
                Kind: 'user',
                Text: 'Can you pull up Acme Corp?',
                SpeakerRole: 'user',
            }),
        ).toBe('[You]: Can you pull up Acme Corp?');

        expect(
            RenderRealtimeMemoryEntry({
                Kind: 'user',
                Text: 'We need the revised enterprise SLA.',
                SpeakerRole: 'remote',
            }),
        ).toBe('[Remote Participant]: We need the revised enterprise SLA.');

        expect(
            RenderRealtimeMemoryEntry({
                Kind: 'user',
                Text: 'Confirmed on our end.',
                SpeakerRole: 'remote',
                SpeakerLabel: 'Jordan (Acme)',
            }),
        ).toBe('[Jordan (Acme)]: Confirmed on our end.');
    });

    it('fires OnEvictionWatermark and consumes oldest batch while preserving recent tail and keyed state', () => {
        const onWatermark = vi.fn();
        const memory = new RealtimeConversationMemory({
            MaxSeedChars: 400,
            EvictionWatermarkRatio: 0.5,
            OnEvictionWatermark: onWatermark,
        });

        memory.Record({ Kind: 'note', Text: 'Prior summary baseline', StateKey: 'rolling_call_summary' });
        memory.Record({
            Kind: 'user',
            Text: 'First speaker turn with enough text to matter in the transcript.',
            SpeakerRole: 'remote',
            SpeakerLabel: 'Customer',
            ItemId: 'item-1',
        });
        memory.Record({ Kind: 'assistant', Text: 'Acknowledged the first point from the customer.' });
        memory.Record({
            Kind: 'user',
            Text: 'Second speaker turn discussing pricing tiers and renewal dates.',
            SpeakerRole: 'user',
            ItemId: 'item-2',
        });
        memory.Record({ Kind: 'assistant', Text: 'Noted pricing tiers and renewal dates.' });
        memory.Record({
            Kind: 'user',
            Text: 'Most recent turn that should stay verbatim in the rolling window.',
            SpeakerRole: 'remote',
            ItemId: 'item-3',
        });

        expect(onWatermark).toHaveBeenCalled();
        const metricsBefore = memory.GetCompactionMetrics();
        expect(metricsBefore.UtilizationRatio).toBeGreaterThanOrEqual(0.5);
        expect(metricsBefore.CompactionRecommended).toBe(true);
        expect(memory.GetKeyedState('rolling_call_summary')).toBe('Prior summary baseline');

        const batch = memory.ConsumeOldestBatchForCompaction(120);
        expect(batch.Entries.length).toBeGreaterThanOrEqual(2);
        expect(batch.CharsConsumed).toBeGreaterThan(0);
        expect(batch.ItemIds).toContain('item-1');

        // Keyed rolling summary and newest tail remain intact; consumed entries are NOT silently dropped
        expect(memory.DroppedEntryCount).toBe(0);
        expect(memory.GetKeyedState('rolling_call_summary')).toBe('Prior summary baseline');
        const seedText = memory.Seed().Entries.map(RenderRealtimeMemoryEntry).join('\n');
        expect(seedText).toContain('Prior summary baseline');
        expect(seedText).toContain('Most recent turn');
        expect(seedText).not.toContain('First speaker turn');
    });
});
