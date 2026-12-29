import { describe, expect, it } from 'vitest';
import {
    ComputeSnapshotIntervalMs, IsValidEmbedChrome, NormalizeEmbedChrome, NormalizeMediaPlayback,
    NormalizeSnapshotPolicy, ValidateSnapshotSchedule, type SnapshotSchedule
} from '../../common/embed-policy.js';
import { ParseDocumentBlocks, PatchDocumentBlockSpec, SerializeDocumentBlock, type DocumentBlockSpec } from '../document-blocks.js';

describe('document embed presentation', () => {
    const legacy: DocumentBlockSpec = { BlockID: 'a', Mode: 'Live', Kind: 'Artifact', ArtifactID: 'src', VersionID: 'v' };
    it('preserves legacy Markdown and keeps snapshot delivery independent from execution', () => {
        const block = PatchDocumentBlockSpec(legacy, {
            EmbedChrome: 'full', MediaPlayback: { ShowControls: false, Loop: true }, RenditionID: 'r',
            SnapshotPolicy: { Mode: 'Scheduled', Schedule: { Frequency: 'Daily' } }
        });
        for (const spec of [legacy, block]) {
            const directive = SerializeDocumentBlock(spec);
            expect(ParseDocumentBlocks(directive)[0].BlockSpec).toEqual(spec);
        }
        expect(block.Mode).toBe('Live');
        expect(legacy).not.toHaveProperty('EmbedChrome');
    });
    it('applies surface defaults without enabling playback', () => {
        expect(IsValidEmbedChrome('minimal')).toBe(true);
        expect(NormalizeEmbedChrome('unexpected', 'minimal')).toBe('minimal');
        expect(NormalizeEmbedChrome(null)).toBe('content-only');
        expect(NormalizeMediaPlayback()).toEqual({ AutoplayMuted: false, Loop: false, ShowControls: true });
        expect(NormalizeMediaPlayback({ AutoplayMuted: true, ShowControls: false })).toMatchObject({ AutoplayMuted: true, ShowControls: false });
    });
    const intervals: [SnapshotSchedule, number][] = [
        [{ Frequency: 'Hourly' }, 60], [{ Frequency: 'Daily' }, 1440], [{ Frequency: 'Weekly' }, 10080],
        [{ Frequency: 'Custom', IntervalMinutes: 15 }, 15], [{ Frequency: 'Custom', IntervalMinutes: 10080 }, 10080]
    ];
    it.each(intervals)('computes an interval for %j', (schedule, minutes) => {
        expect(ValidateSnapshotSchedule(schedule)).toBe(true);
        expect(ComputeSnapshotIntervalMs(NormalizeSnapshotPolicy({ Mode: 'Scheduled', Schedule: schedule }))).toBe(minutes * 60000);
    });
    it.each([14, 10081, 15.1, Infinity, NaN, '60', null])('rejects invalid minutes %s', minutes => {
        const schedule = { Frequency: 'Custom', IntervalMinutes: minutes };
        expect(ValidateSnapshotSchedule(schedule)).toBe(false);
        expect(ComputeSnapshotIntervalMs(NormalizeSnapshotPolicy({ Mode: 'Scheduled', Schedule: schedule }))).toBeNull();
    });
});
