import { describe, it, expect, vi, afterEach } from 'vitest';
import { Config } from '@oclif/core';
import TestBenchmark from '../commands/test/benchmark.js';
import { BenchmarkCommand } from '@memberjunction/testing-cli';

describe('TestBenchmark CLI command (mj test benchmark)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('declares core benchmark flags and --format -f shorthand', () => {
    expect(TestBenchmark.flags.suite).toBeDefined();
    expect(TestBenchmark.flags.test).toBeDefined();
    expect(TestBenchmark.flags.compare).toBeDefined();
    expect(TestBenchmark.flags['update-baseline']).toBeDefined();
    expect(TestBenchmark.flags['baseline-file']).toBeDefined();
    expect(TestBenchmark.flags['history-file']).toBeDefined();
    expect(TestBenchmark.flags['artifacts-dir']).toBeDefined();
    expect(TestBenchmark.flags['strict-timing']).toBeDefined();
    expect(TestBenchmark.flags.format.char).toBe('f');
  });

  it('forwards parsed arguments and flags to BenchmarkCommand.Execute', async () => {
    const executeSpy = vi.spyOn(BenchmarkCommand.prototype, 'Execute').mockResolvedValue(undefined);
    const config = new Config({ root: process.cwd() });
    vi.spyOn(config, 'runHook').mockResolvedValue({ successes: [], failures: [] });

    const cmd = new TestBenchmark(
      [
        '--suite=Performance Benchmarks',
        '--update-baseline',
        '--baseline-file=./bench/baselines.json',
        '--history-file=./bench/history.jsonl',
        '--artifacts-dir=./bench/out',
        '--strict-timing',
        '--db-engine=postgresql',
        '--format=json',
      ],
      config,
    );

    await cmd.run();

    expect(executeSpy).toHaveBeenCalledTimes(1);
    const [target, passedFlags] = executeSpy.mock.calls[0];
    expect(target).toBeUndefined();
    expect(passedFlags.Suite).toBe('Performance Benchmarks');
    expect(passedFlags.Compare).toBe(true);
    expect(passedFlags.UpdateBaseline).toBe(true);
    expect(passedFlags.BaselineFile).toBe('./bench/baselines.json');
    expect(passedFlags.HistoryFile).toBe('./bench/history.jsonl');
    expect(passedFlags.ArtifactsDir).toBe('./bench/out');
    expect(passedFlags.StrictTiming).toBe(true);
    expect(passedFlags.DbEngine).toBe('postgresql');
    expect(passedFlags.format).toBe('json');
  });

  it('supports --no-compare and positional target', async () => {
    const executeSpy = vi.spyOn(BenchmarkCommand.prototype, 'Execute').mockResolvedValue(undefined);
    const config = new Config({ root: process.cwd() });
    vi.spyOn(config, 'runHook').mockResolvedValue({ successes: [], failures: [] });

    const cmd = new TestBenchmark(['Core Perf Suite', '--no-compare'], config);
    await cmd.run();

    const [target, passedFlags] = executeSpy.mock.calls[0];
    expect(target).toBe('Core Perf Suite');
    expect(passedFlags.Compare).toBe(false);
  });

  it('declares and forwards --calibrate and --advisory flags', async () => {
    expect(TestBenchmark.flags.calibrate).toBeDefined();
    expect(TestBenchmark.flags.advisory).toBeDefined();

    const executeSpy = vi.spyOn(BenchmarkCommand.prototype, 'Execute').mockResolvedValue(undefined);
    const config = new Config({ root: process.cwd() });
    vi.spyOn(config, 'runHook').mockResolvedValue({ successes: [], failures: [] });

    const cmd = new TestBenchmark(['Core Perf Suite', '--calibrate=5', '--advisory'], config);
    await cmd.run();

    const [, passedFlags] = executeSpy.mock.calls[0];
    expect(passedFlags.Calibrate).toBe(5);
    expect(passedFlags.Advisory).toBe(true);
  });
});
