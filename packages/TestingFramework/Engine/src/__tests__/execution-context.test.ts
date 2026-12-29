import { describe, it, expect } from 'vitest';
import { GatherExecutionContext } from '../utils/execution-context';

describe('GatherExecutionContext', () => {
    it('collects base runtime context and merges optional benchmark extras', () => {
        const base = GatherExecutionContext();
        expect(base.osType).toBeTruthy();
        expect(base.nodeVersion).toBe(process.version);
        expect(base.MachineProfileKey).toBeUndefined();

        const enriched = GatherExecutionContext({
            MachineProfileKey: 'darwin-arm64-apple-m5-16c-sqlserver22-local',
            MachineProfile: { CpuModel: 'Apple M5', CpuCalibrationMs: 8.5 },
        });
        expect(enriched.osType).toBe(base.osType);
        expect(enriched.MachineProfileKey).toBe('darwin-arm64-apple-m5-16c-sqlserver22-local');
        expect(enriched.MachineProfile).toEqual({ CpuModel: 'Apple M5', CpuCalibrationMs: 8.5 });
    });
});
