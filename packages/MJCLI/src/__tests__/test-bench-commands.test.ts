import { afterEach, describe, expect, it, vi } from 'vitest';
import { Config } from '@oclif/core';
import { MJBenchCommand } from '@memberjunction/testing-cli';
import TestBenchRun from '../commands/test/bench/run.js';
import TestBenchExport from '../commands/test/bench/export.js';
import TestBenchLeaderboard from '../commands/test/bench/leaderboard.js';
import TestBenchCompare from '../commands/test/bench/compare.js';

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

  it('rejects --k values below 1', async () => {
    const cmd = new TestBenchRun(['--configs', 'Fast', '--k', '0', '--dry-run'], makeConfig());
    await expect(cmd.run()).rejects.toThrow(/at least 1|greater than or equal to 1|min/i);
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
    });
  });

  it('exits non-zero when mj test bench compare fails regression thresholds', async () => {
    vi.spyOn(MJBenchCommand.prototype, 'Compare').mockReturnValue(1);
    const cmd = new TestBenchCompare(
      ['--baseline', 'mj-bench/leaderboard/latest.json', '--candidate', 'candidate.json'],
      makeConfig(),
    );

    await expect(cmd.run()).rejects.toThrow(/EEXIT: 1/);
  });
});
