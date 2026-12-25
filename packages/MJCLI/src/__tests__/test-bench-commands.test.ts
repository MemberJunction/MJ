import { afterEach, describe, expect, it, vi } from 'vitest';
import { Config } from '@oclif/core';
import { MJBenchCommand } from '@memberjunction/testing-cli';
import TestBenchRun from '../commands/test/bench/run.js';
import TestBenchExport from '../commands/test/bench/export.js';
import TestBenchLeaderboard from '../commands/test/bench/leaderboard.js';
import TestBenchCompare from '../commands/test/bench/compare.js';
import TestBenchCalibrate from '../commands/test/bench/calibrate.js';

describe('mj test bench CLI commands', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeConfig(): Config {
    const config = new Config({ root: process.cwd() });
    vi.spyOn(config, 'runHook').mockResolvedValue({ successes: [], failures: [] });
    return config;
  }

  it('forwards parsed flags for mj test bench run', async () => {
    const runSpy = vi.spyOn(MJBenchCommand.prototype, 'Run').mockResolvedValue(undefined);
    const cmd = new TestBenchRun(
      [
        '--configs', 'Fast,Standard,High Power',
        '--k', '3',
        '--dry-run',
        '--max-cost-usd', '12.50',
        '--timeout-ms', '45000',
        '--judge-config', 'MJ Bench Judge',
        '--skip-export',
        '--skip-leaderboard',
        '--manifest', '/tmp/mjb-manifest.json',
      ],
      makeConfig(),
    );

    await cmd.run();

    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(runSpy.mock.calls[0][0]).toMatchObject({
      Configs: 'Fast,Standard,High Power',
      K: 3,
      DryRun: true,
      MaxCostUsd: 12.5,
      TimeoutMs: 45000,
      JudgeConfig: 'MJ Bench Judge',
      SkipExport: true,
      SkipLeaderboard: true,
      ManifestPath: '/tmp/mjb-manifest.json',
      SuitePrefix: 'MJ Bench',
    });
  });

  it('forwards --model, --models, --family, --calibrate, and --advisory flags for side-by-side sweeps', async () => {
    const runSpy = vi.spyOn(MJBenchCommand.prototype, 'Run').mockResolvedValue(undefined);
    const cmd = new TestBenchRun(
      [
        '--model', 'Gemini 2.5 Pro',
        '--models', 'GPT 5.4,Claude Opus 4.6',
        '--family', 'Google Gemini',
        '--config', 'Standard',
        '--calibrate', '8',
        '--advisory',
        '--dry-run',
      ],
      makeConfig(),
    );

    await cmd.run();

    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(runSpy.mock.calls[0][0]).toMatchObject({
      Configs: 'Standard',
      Models: 'GPT 5.4,Claude Opus 4.6,Gemini 2.5 Pro',
      Families: 'Google Gemini',
      CalibrateRuns: 8,
      Advisory: true,
      DryRun: true,
    });
  });

  it('rejects mj test bench run with exit code 1 (not oclif default 2) when no targets are supplied or Run crashes (H1)', async () => {
    const noTargetCmd = new TestBenchRun(['--dry-run'], makeConfig());
    try {
      await noTargetCmd.run();
      expect.unreachable('should have thrown');
    } catch (err) {
      const oclifErr = err as { oclif?: { exit?: number }; message?: string };
      expect(oclifErr.oclif?.exit).toBe(1);
      expect(oclifErr.message).toMatch(/Specify at least one target/i);
    }

    vi.spyOn(MJBenchCommand.prototype, 'Run').mockRejectedValue(new Error('DB connection failed'));
    const crashCmd = new TestBenchRun(['--configs', 'Standard'], makeConfig());
    try {
      await crashCmd.run();
      expect.unreachable('should have thrown');
    } catch (err) {
      const oclifErr = err as { oclif?: { exit?: number } };
      expect(oclifErr.oclif?.exit).toBe(1);
    }
  });

  it('rejects --k values below 1 with exit code 1 (not oclif default 2)', async () => {
    const cmd = new TestBenchRun(['--configs', 'Fast', '--k', '0', '--dry-run'], makeConfig());
    try {
      await cmd.run();
      expect.unreachable('should have rejected --k 0');
    } catch (err) {
      const oclifErr = err as { oclif?: { exit?: number }; message?: string };
      expect(oclifErr.oclif?.exit).toBe(1);
      expect(oclifErr.message).toMatch(/at least 1|greater than or equal to 1|min/i);
    }
  });

  it('forwards parsed flags for mj test bench export', async () => {
    const exportSpy = vi.spyOn(MJBenchCommand.prototype, 'Export').mockResolvedValue(2);
    const cmd = new TestBenchExport(
      ['--mj-version', '6.2.0', '--suite-run-id', 'sr-1', '--skip-leaderboard'],
      makeConfig(),
    );

    await cmd.run();

    expect(exportSpy).toHaveBeenCalledWith({
      Definition: undefined,
      OutputDir: undefined,
      MjVersion: '6.2.0',
      SuiteRunIds: ['sr-1'],
      SkipLeaderboard: true,
      Force: false,
    });
  });

  it('forwards --force for mj test bench export', async () => {
    const exportSpy = vi.spyOn(MJBenchCommand.prototype, 'Export').mockResolvedValue(1);
    const cmd = new TestBenchExport(['--force'], makeConfig());
    await cmd.run();
    expect(exportSpy).toHaveBeenCalledWith({
      Definition: undefined,
      OutputDir: undefined,
      MjVersion: undefined,
      SuiteRunIds: undefined,
      SkipLeaderboard: false,
      Force: true,
    });
  });

  it('forwards parsed flags for mj test bench leaderboard', async () => {
    const lbSpy = vi.spyOn(MJBenchCommand.prototype, 'Leaderboard').mockReturnValue({
      version: '1.0.0',
      generatedAt: '2026-12-22T00:00:00Z',
      latestMjVersion: null,
      entries: [],
    });
    const cmd = new TestBenchLeaderboard(['--format', 'json', '--include-partial'], makeConfig());

    await cmd.run();

    expect(lbSpy).toHaveBeenCalledWith({
      OutputDir: undefined,
      Format: 'json',
      IncludePartial: true,
      IncludeInconclusive: false,
    });
  });

  it('preserves exact exit codes 0, 1 (regression & crash), and 2 (inconclusive) on mj test bench compare (H1 + M3)', async () => {
    const compareSpy = vi.spyOn(MJBenchCommand.prototype, 'Compare').mockReturnValue(1);
    const regCmd = new TestBenchCompare(
      ['--baseline', 'mj-bench/leaderboard/latest.json', '--candidate', 'candidate.json'],
      makeConfig(),
    );
    try {
      await regCmd.run();
      expect.unreachable('should have exited 1');
    } catch (err) {
      expect((err as { oclif?: { exit?: number } }).oclif?.exit).toBe(1);
    }

    compareSpy.mockReturnValue(2);
    const incCmd = new TestBenchCompare(
      [
        '--baseline', 'mj-bench/leaderboard/latest.json',
        '--candidate', 'candidate.json',
        '--advisory',
        '--allow-missing-baseline',
      ],
      makeConfig(),
    );
    try {
      await incCmd.run();
      expect.unreachable('should have exited 2');
    } catch (err) {
      expect((err as { oclif?: { exit?: number } }).oclif?.exit).toBe(2);
    }
    expect(compareSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        Advisory: true,
        AllowMissingBaseline: true,
      }),
    );

    // Unexpected crash must exit 1 (never oclif default 2!)
    compareSpy.mockImplementation(() => {
      throw new Error('Malformed JSON');
    });
    const crashCmd = new TestBenchCompare(
      ['--baseline', 'mj-bench/leaderboard/latest.json', '--candidate', 'candidate.json'],
      makeConfig(),
    );
    try {
      await crashCmd.run();
      expect.unreachable('should have exited 1');
    } catch (err) {
      expect((err as { oclif?: { exit?: number } }).oclif?.exit).toBe(1);
    }
  });

  it('forwards parsed flags for mj test bench calibrate', async () => {
    const calSpy = vi.spyOn(MJBenchCommand.prototype, 'Calibrate').mockResolvedValue({
      schemaVersion: '1.0.0',
      generatedAt: '2026-12-23T00:00:00Z',
      benchmarkVersion: '1.0.0',
      mjVersion: '6.3.0',
      gitSha: 'abcdef1',
      configSlug: 'standard',
      aiConfigurationName: 'Standard',
      scores: [84, 84.2, 84.1, 84.0, 84.3, 84.1, 84.2, 84.0],
      calibration: {
        SampleCount: 8,
        Mean: 84.11,
        StdDev: 0.11,
        Min: 84,
        Max: 84.3,
        Median: 84.1,
        MaxObservedDrop: 0.3,
        HeadlineDropThreshold: 3,
        CriticalDropThreshold: 2,
        HeadlineFalsePositiveRate: 0,
        CriticalFalsePositiveRate: 0,
        RecommendedHeadlineFloor: 0.3,
        RecommendedCriticalFloor: 0.3,
        ThresholdValidated: true,
      },
    });
    const cmd = new TestBenchCalibrate(
      ['--config', 'Standard', '--runs', '8', '--k', '2', '--format', 'json', '--dry-run'],
      makeConfig(),
    );

    await cmd.run();

    expect(calSpy).toHaveBeenCalledTimes(1);
    expect(calSpy.mock.calls[0][0]).toMatchObject({
      Config: 'Standard',
      Runs: 8,
      K: 2,
      Format: 'json',
      DryRun: true,
    });
  });
});
