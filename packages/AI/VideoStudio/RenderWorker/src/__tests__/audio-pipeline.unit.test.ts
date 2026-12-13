import { describe, expect, it } from 'vitest';
import {
    ComputeShortfallPreGainDb,
    NeedsLoudnessShortfallRecovery,
    ShouldSelectRecoveredAudio,
} from '../index.js';
import type { DeliveredAudioMeasurement } from '../audio/ffmpeg-audio.js';

function measurement(lufs: number | undefined, tpDb: number | undefined): DeliveredAudioMeasurement {
    return {
        Loudness: { IntegratedLufs: lufs, TruePeakDb: tpDb, LoudnessRangeLu: 6 },
        Peaks: { PeakLevelDb: tpDb, PeakCount: 0 },
    };
}

describe('audio-pipeline pure shortfall-recovery helpers (Findings 1283/1287)', () => {
    it('NeedsLoudnessShortfallRecovery triggers below target - (tolerance - 0.25) and ignores silent/loud mixes', () => {
        // Default target=-14, tolerance=1.5 -> floor is -15.25 LUFS
        expect(NeedsLoudnessShortfallRecovery(-15.26, -14, 1.5)).toBe(true);
        expect(NeedsLoudnessShortfallRecovery(-16.6, -14, 1.5)).toBe(true);
        expect(NeedsLoudnessShortfallRecovery(-15.24, -14, 1.5)).toBe(false);
        expect(NeedsLoudnessShortfallRecovery(-14.1, -14, 1.5)).toBe(false);
        expect(NeedsLoudnessShortfallRecovery(-11.0, -14, 1.5)).toBe(false);
        expect(NeedsLoudnessShortfallRecovery(-65, -14, 1.5)).toBe(false);
        expect(NeedsLoudnessShortfallRecovery(undefined, -14, 1.5)).toBe(false);
        expect(NeedsLoudnessShortfallRecovery(Number.NaN, -14, 1.5)).toBe(false);
    });

    it('ComputeShortfallPreGainDb matches (target - InputI) + shortfall * 2.5 + 1.5', () => {
        // InputI=-22.17, delivered=-17.0, target=-14.0 -> base=+8.17, shortfall=3.0*2.5=7.5, offset=+1.5 => 17.17 dB
        expect(ComputeShortfallPreGainDb(-22.17, -17.0, -14.0)).toBeCloseTo(17.17, 5);
        expect(ComputeShortfallPreGainDb(-18.0, -15.5, -14.0)).toBeCloseTo(4.0 + 1.5 * 2.5 + 1.5, 5);
    });

    it('ShouldSelectRecoveredAudio keeps recovered only when strictly closer to target within true-peak tolerance', () => {
        expect(ShouldSelectRecoveredAudio(-14, -1.0, measurement(-17.0, -2.4), measurement(-14.1, -2.3))).toBe(true);
        // Reject when recovery actually landed further away from -14 LUFS than the initial mux
        expect(ShouldSelectRecoveredAudio(-14, -1.0, measurement(-15.3, -2.2), measurement(-15.8, -2.4))).toBe(false);
        // Reject when recovery blew past the true-peak ceiling while initial complied
        expect(ShouldSelectRecoveredAudio(-14, -1.0, measurement(-15.4, -2.0), measurement(-14.0, -0.5))).toBe(false);
        // Reject silent / non-finite recovered result
        expect(ShouldSelectRecoveredAudio(-14, -1.0, measurement(-16.0, -2.0), measurement(undefined, undefined))).toBe(false);
    });
});
