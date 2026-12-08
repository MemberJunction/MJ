import { describe, it, expect } from 'vitest';
import {
    CaptureMachineProfile,
    ComputeCalibratedRatio,
    ComputeMachineProfileKey,
    ComputeMedian,
    ComputePercentile,
    RunCpuCalibration,
    RunDbRoundtripCalibration,
} from '../machine-profile';

describe('machine-profile', () => {
    describe('ComputeMedian & ComputePercentile', () => {
        it('computes median for odd and even series without mutating input', () => {
            const odd = [30, 10, 20];
            expect(ComputeMedian(odd)).toBe(20);
            expect(odd).toEqual([30, 10, 20]);

            expect(ComputeMedian([40, 10, 20, 30])).toBe(25);
            expect(() => ComputeMedian([])).toThrow(/at least one value/);
        });

        it('computes interpolated percentiles accurately', () => {
            expect(ComputePercentile([10, 20, 30, 40, 50], 90)).toBe(46);
            expect(ComputePercentile([42], 90)).toBe(42);
            expect(() => ComputePercentile([], 90)).toThrow(/at least one value/);
        });
    });

    describe('ComputeMachineProfileKey', () => {
        it('produces deterministic Apple Silicon local SQL Server 2022 key', () => {
            const key = ComputeMachineProfileKey({
                OsPlatform: 'darwin',
                Arch: 'arm64',
                CpuModel: 'Apple M5',
                PhysicalCores: 16,
                LogicalCores: 16,
                IsCI: false,
                CiProvider: 'local',
                DbEngine: 'sqlserver',
                DbVersion: 'Microsoft SQL Server 2022 (RTM-CU14) - 16.0.4135.4',
            });
            expect(key).toBe('darwin-arm64-apple-m5-16c-sqlserver22-local');
        });

        it('produces deterministic GitHub Actions Linux PostgreSQL 16 key', () => {
            const key = ComputeMachineProfileKey({
                OsPlatform: 'linux',
                Arch: 'x64',
                CpuModel: 'AMD EPYC 7763 64-Core Processor',
                PhysicalCores: 4,
                LogicalCores: 4,
                IsCI: true,
                CiProvider: 'github-actions',
                DbEngine: 'postgresql',
                DbVersion: 'PostgreSQL 16.4 on x86_64-pc-linux-gnu',
            });
            expect(key).toBe('linux-x64-gha-4c-pg16-ci');
        });

        it('handles Apple Pro/Max/Ultra, Intel, AMD, GitLab CI, and unknown DB variants', () => {
            expect(
                ComputeMachineProfileKey({
                    OsPlatform: 'darwin',
                    Arch: 'arm64',
                    CpuModel: 'Apple M4 Max',
                    PhysicalCores: 14,
                    LogicalCores: 14,
                    IsCI: false,
                    CiProvider: 'local',
                    DbEngine: 'unknown',
                })
            ).toBe('darwin-arm64-apple-m4-max-14c-nodb-local');

            expect(
                ComputeMachineProfileKey({
                    OsPlatform: 'linux',
                    Arch: 'x64',
                    CpuModel: 'Intel(R) Core(TM) i9-14900K',
                    PhysicalCores: 24,
                    LogicalCores: 32,
                    IsCI: false,
                    CiProvider: 'local',
                    DbEngine: 'sqlserver',
                    DbVersion: '15.0.4365.2',
                })
            ).toBe('linux-x64-intel-i9-24c-sqlserver19-local');

            expect(
                ComputeMachineProfileKey({
                    OsPlatform: 'linux',
                    Arch: 'x64',
                    CpuModel: 'AMD EPYC 7763',
                    PhysicalCores: 8,
                    LogicalCores: 8,
                    IsCI: true,
                    CiProvider: 'gitlab-ci',
                    DbEngine: 'postgresql',
                    DbVersion: '17.1',
                })
            ).toBe('linux-x64-gitlab-8c-pg17-ci');
        });
    });

    describe('Calibration helpers', () => {
        it('runs deterministic CPU calibration with injected clock and computes calibrated ratio', () => {
            let now = 0;
            const steps = [0, 8, 8, 20, 20, 30]; // deltas: 8, 12, 10 -> median 10
            let idx = 0;
            const clock = (): number => {
                now = steps[idx++] ?? now + 10;
                return now;
            };

            const cpuMs = RunCpuCalibration({
                Iterations: 100,
                WarmupTrials: 0,
                Trials: 3,
                Clock: clock,
            });
            expect(cpuMs).toBe(10);
            expect(ComputeCalibratedRatio(45, cpuMs)).toBe(4.5);
            expect(ComputeCalibratedRatio(45, 0)).toBe(900); // floored at 0.05ms
        });

        it('measures DB roundtrip calibration via SELECT 1 median', async () => {
            const executed: string[] = [];
            const times = [0, 3, 3, 9, 9, 14]; // deltas: 3, 6, 5 -> median 5
            let idx = 0;
            const clock = (): number => times[idx++] ?? 14;

            const dbMs = await RunDbRoundtripCalibration(
                async (sql) => {
                    executed.push(sql);
                    return [{ Probe: 1 }];
                },
                { WarmupTrials: 1, Trials: 3, Clock: clock }
            );

            expect(executed).toHaveLength(4);
            expect(executed.every((q) => q.includes('SELECT 1'))).toBe(true);
            expect(dbMs).toBe(5);
        });
    });

    describe('CaptureMachineProfile', () => {
        it('captures local macOS + SQL Server 2022 profile with CPU and DB calibration', async () => {
            let tick = 0;
            const clock = (): number => {
                tick += 4;
                return tick;
            };

            const profile = await CaptureMachineProfile({
                DbEngine: 'sqlserver',
                DbHost: 'localhost',
                Env: {},
                HardwareOverride: {
                    CpuModel: 'Apple M5',
                    Arch: 'arm64',
                    PhysicalCores: 16,
                    LogicalCores: 16,
                    TotalMemoryGB: 64,
                    OsPlatform: 'darwin',
                    OsRelease: '24.3.0',
                    NodeVersion: 'v22.14.0',
                },
                ExecuteSql: async (sql) => {
                    if (sql.includes('@@VERSION')) {
                        return [{ Version: 'Microsoft SQL Server 2022 (RTM-CU14) - 16.0.4135.4\nCopyright' }];
                    }
                    return [{ Probe: 1 }];
                },
                CalibrationOptions: {
                    CpuIterations: 200,
                    WarmupTrials: 1,
                    Trials: 3,
                    DbTrials: 3,
                    Clock: clock,
                },
            });

            expect(profile.MachineProfileKey).toBe('darwin-arm64-apple-m5-16c-sqlserver22-local');
            expect(profile.IsCI).toBe(false);
            expect(profile.CiProvider).toBe('local');
            expect(profile.DbEngine).toBe('sqlserver');
            expect(profile.DbHostType).toBe('local-docker');
            expect(profile.DbVersion).toContain('SQL Server 2022');
            expect(profile.CpuCalibrationMs).toBe(4);
            expect(profile.DbRoundtripCalibrationMs).toBe(4);
            expect(profile.TotalMemoryGB).toBe(64);
        });

        it('captures GitHub Actions + PostgreSQL 16 profile and respects SkipDbCalibration', async () => {
            const executed: string[] = [];
            const profile = await CaptureMachineProfile({
                DbEngine: 'postgresql',
                DbHost: 'postgres',
                SkipDbCalibration: true,
                Env: {
                    GITHUB_ACTIONS: 'true',
                    ImageOS: 'ubuntu24',
                },
                HardwareOverride: {
                    CpuModel: 'AMD EPYC 7763 64-Core Processor',
                    Arch: 'x64',
                    PhysicalCores: 4,
                    LogicalCores: 4,
                    TotalMemoryGB: 16,
                    OsPlatform: 'linux',
                    OsRelease: '6.8.0',
                    NodeVersion: 'v22.14.0',
                },
                ExecuteSql: async (sql) => {
                    executed.push(sql);
                    return [{ Version: 'PostgreSQL 16.4 on x86_64-pc-linux-gnu' }];
                },
                CalibrationOptions: { CpuIterations: 100, WarmupTrials: 0, Trials: 2 },
            });

            expect(profile.MachineProfileKey).toBe('linux-x64-gha-4c-pg16-ci');
            expect(profile.IsCI).toBe(true);
            expect(profile.CiProvider).toBe('github-actions');
            expect(profile.CiRunnerLabel).toBe('ubuntu24');
            expect(profile.DbHostType).toBe('ci-container');
            expect(profile.DbRoundtripCalibrationMs).toBeUndefined();
            // Only SELECT version() ran, NOT SELECT 1
            expect(executed).toEqual(['SELECT version() AS Version']);
        });

        it('handles SQL Server build numbers (15.0.2000.5) and Azure SQL (12.0.2000.8) without misreading 2000 as a year', () => {
            expect(
                ComputeMachineProfileKey({
                    OsPlatform: 'linux',
                    Arch: 'x64',
                    CpuModel: 'AMD EPYC 7763',
                    PhysicalCores: 4,
                    LogicalCores: 4,
                    IsCI: true,
                    CiProvider: 'github-actions',
                    DbEngine: 'sqlserver',
                    DbVersion: '15.0.2000.5',
                })
            ).toBe('linux-x64-gha-4c-sqlserver19-ci');

            expect(
                ComputeMachineProfileKey({
                    OsPlatform: 'linux',
                    Arch: 'x64',
                    CpuModel: 'AMD EPYC 7763',
                    PhysicalCores: 4,
                    LogicalCores: 4,
                    IsCI: true,
                    CiProvider: 'github-actions',
                    DbEngine: 'sqlserver',
                    DbVersion: 'Microsoft SQL Azure (RTM) - 12.0.2000.8',
                })
            ).toBe('linux-x64-gha-4c-azuresql-ci');
        });

        it('keeps MachineProfileKey invariant across OS patch versions and CPU model whitespace', async () => {
            const p1 = await CaptureMachineProfile({
                DbEngine: 'sqlserver',
                DbVersion: 'Microsoft SQL Server 2022',
                Env: {},
                HardwareOverride: {
                    CpuModel: 'Apple M5',
                    Arch: 'arm64',
                    PhysicalCores: 16,
                    LogicalCores: 16,
                    TotalMemoryGB: 64,
                    OsPlatform: 'darwin',
                    OsRelease: '24.3.0',
                    NodeVersion: 'v22.14.0',
                },
                CalibrationOptions: { CpuIterations: 50, WarmupTrials: 0, Trials: 1 },
            });
            const p2 = await CaptureMachineProfile({
                DbEngine: 'sqlserver',
                DbVersion: 'Microsoft SQL Server 2022',
                Env: {},
                HardwareOverride: {
                    CpuModel: '   Apple    M5   ',
                    Arch: 'arm64',
                    PhysicalCores: 16,
                    LogicalCores: 16,
                    TotalMemoryGB: 64,
                    OsPlatform: 'darwin',
                    OsRelease: '24.3.99',
                    NodeVersion: 'v22.15.1',
                },
                CalibrationOptions: { CpuIterations: 50, WarmupTrials: 0, Trials: 1 },
            });
            expect(p1.MachineProfileKey).toBe(p2.MachineProfileKey);
            expect(p1.MachineProfileKey).toBe('darwin-arm64-apple-m5-16c-sqlserver22-local');
        });

        it('degrades gracefully when DB version and SELECT 1 probes fail on a restricted/failing provider', async () => {
            const profile = await CaptureMachineProfile({
                DbEngine: 'sqlserver',
                DbHost: 'localhost',
                Env: {},
                HardwareOverride: {
                    CpuModel: 'Apple M5',
                    Arch: 'arm64',
                    PhysicalCores: 16,
                    LogicalCores: 16,
                    TotalMemoryGB: 64,
                    OsPlatform: 'darwin',
                    OsRelease: '24.3.0',
                    NodeVersion: 'v22.14.0',
                },
                ExecuteSql: async () => {
                    throw new Error('permission denied for probe');
                },
                CalibrationOptions: { CpuIterations: 50, WarmupTrials: 0, Trials: 1 },
            });

            expect(profile.DbVersion).toBe('unknown');
            expect(profile.DbRoundtripCalibrationMs).toBeUndefined();
            expect(profile.MachineProfileKey).toBe('darwin-arm64-apple-m5-16c-sqlserver-local');
        });

        it('rejects non-finite and negative inputs in ComputeCalibratedRatio', () => {
            expect(() => ComputeCalibratedRatio(Number.NaN, 10)).toThrow(RangeError);
            expect(() => ComputeCalibratedRatio(Number.POSITIVE_INFINITY, 10)).toThrow(RangeError);
            expect(() => ComputeCalibratedRatio(-1, 10)).toThrow(RangeError);
            expect(() => ComputeCalibratedRatio(10, Number.NaN)).toThrow(RangeError);
            expect(() => ComputeCalibratedRatio(10, -5)).toThrow(RangeError);
        });
    });
});
