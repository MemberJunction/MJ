import { describe, it, expect, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { Writable } from 'node:stream';
import { Config } from '@oclif/core';
import { WORLD_MANIFEST_SCHEMA_VERSION, ValidateWorldManifest, type WorldManifest } from '@memberjunction/testing-engine';
import { NormalizeAppSource, ParseGitHubUrl } from '@memberjunction/open-app-engine';
import {
  ApplyEstateLayerOverrides,
  BuildBenchConfig,
  BuildEstateCertPlan,
  BuildEstateCertReceipt,
  BuildOpenAppDagFromManifests,
  ComputeReceiptHash,
  CreateDefaultEstateStepRunner,
  DEFAULT_COMPOSE_KILL_GRACE_MS,
  DEFAULT_ESTATE_CONCURRENCY,
  DEFAULT_ESTATE_DAG,
  DEFAULT_KILL_GRACE_MS,
  DEFAULT_STEP_TIMEOUT_MS,
  DeriveLayerDbDatabase,
  DialectToDbPlatform,
  DiscoverOpenAppDagFromRepos,
  ExecuteEstateCertPlan,
  FULL_GIT_SHA_PATTERN,
  FindMonorepoRoot,
  GroupEstateLayersIntoLevels,
  LoadEstateLayerOverrides,
  ParseConcurrency,
  ParseDialects,
  ParseOpenAppManifestJson,
  RedactPlanSecrets,
  SortEstateLayers,
  type EstateDagConfig,
  type EstateSignalHooks,
  type EstateStepRunner,
} from '../lib/estate-certify/index.js';
import {
  IsInsideMonorepo,
  RunComposeWaitFor,
  type ComposeWaitForLifecycleHooks,
  type ComposeWaitForRunner,
} from '../lib/regression/docker-helpers.js';
import TestEstateCertify, {
  ResolveGitCommit,
  VerifyLayerRepositories,
  VerifyRefAndWorkingTree,
  type GitRunner,
} from '../commands/test/estate-certify.js';

const TEST_SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TEST_SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TEST_SHA_C = 'cccccccccccccccccccccccccccccccccccccccc';

const MULTI_LAYER_DAG: EstateDagConfig = {
  SchemaVersion: 1,
  Layers: [
    {
      AppSlug: 'bizapps-orders',
      Layer: 2,
      DependsOn: ['bizapps-common'],
      Repo: 'https://github.com/MemberJunction/bizapps-orders',
      HasNewCommitsSincePriorEdge: true,
      SuiteNames: ['bizapps-orders Integration Tests'],
      BenchmarkSuiteName: 'bizapps-orders Performance Benchmarks',
      RegressionSuiteName: 'bizapps-orders Regression Suite',
    },
    {
      AppSlug: 'bizapps-common',
      Layer: 1,
      DependsOn: ['core-mj'],
      Repo: 'https://github.com/MemberJunction/bizapps-common',
      HasNewCommitsSincePriorEdge: false,
      SuiteNames: ['bizapps-common Integration Tests'],
      BenchmarkSuiteName: 'bizapps-common Performance Benchmarks',
      RegressionSuiteName: 'bizapps-common Regression Suite',
    },
    {
      AppSlug: 'core-mj',
      Layer: 0,
      DependsOn: [],
      HasNewCommitsSincePriorEdge: true,
      SuiteNames: ['Integration Tests — Deterministic'],
      RegressionSuiteName: 'MJ Explorer Regression Suite',
    },
    {
      AppSlug: 'bizapps-billing',
      Layer: 2,
      DependsOn: ['bizapps-common'],
      Repo: 'https://github.com/MemberJunction/bizapps-billing',
      HasNewCommitsSincePriorEdge: false,
      SuiteNames: ['bizapps-billing Integration Tests'],
      RegressionSuiteName: 'bizapps-billing Regression Suite',
    },
  ],
};

function makeLayerManifest(
  appSlug: string,
  dependsOn: string[],
  recordKey: string,
  recordId: string,
  gitSha: string = TEST_SHA_A,
): WorldManifest {
  return {
    SchemaVersion: WORLD_MANIFEST_SCHEMA_VERSION,
    Layer: {
      AppSlug: appSlug,
      Version: '6.3.0-edge.7',
      GitSha: gitSha,
      HasNewCommitsSincePriorEdge: true,
      DependsOn: dependsOn,
    },
    Identities: {
      admin: {
        UserId: '11111111-1111-4111-8111-111111111111',
        Email: 'admin@world.test',
        AppSlug: 'core-mj',
      },
    },
    Records: {
      [recordKey]: {
        Entity: 'MJ: Queries',
        Id: recordId,
        AppSlug: appSlug,
      },
    },
    SecurityExpectations: [],
    UiCoverageMap: [],
    GeneratedAt: '2026-12-22T12:00:00.000Z',
  };
}

describe('mj test estate-certify planner and runner', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('exposes the expected oclif CLI flags', () => {
    expect(Object.keys(TestEstateCertify.flags)).toEqual(
      expect.arrayContaining([
        'ref',
        'tier',
        'dialects',
        'bench',
        'apps',
        'manifest-out',
        'receipt-out',
        'dry-run',
        'dag-config',
      ]),
    );
  });

  it('topologically sorts OpenApp DAG layers and detects cycles and unknown deps', () => {
    const sorted = SortEstateLayers(MULTI_LAYER_DAG.Layers);
    expect(sorted.map((l) => l.AppSlug)).toEqual([
      'core-mj',
      'bizapps-common',
      'bizapps-billing',
      'bizapps-orders',
    ]);

    expect(() =>
      SortEstateLayers([
        { AppSlug: 'a', Layer: 1, DependsOn: ['b'] },
        { AppSlug: 'b', Layer: 1, DependsOn: ['a'] },
      ]),
    ).toThrow(/Cycle detected/);

    expect(() =>
      SortEstateLayers([{ AppSlug: 'a', Layer: 1, DependsOn: ['missing'] }]),
    ).toThrow(/unknown app 'missing'/);
  });

  it('enforces the unchanged-app canary rule, uses DB_PLATFORM, and emits real CLI commands', () => {
    expect(DialectToDbPlatform('mssql')).toBe('sqlserver');
    expect(DialectToDbPlatform('postgres')).toBe('postgresql');

    const dagWithSeed: EstateDagConfig = {
      SchemaVersion: 1,
      DefaultStepTimeoutMs: 120_000,
      DialectEnv: {
        postgres: { PG_HOST: 'pg.test', DB_PORT: '5432' },
      },
      Layers: MULTI_LAYER_DAG.Layers.map((l) =>
        l.AppSlug === 'core-mj'
          ? {
              ...l,
              WorldSeedScript: './seed-core.mjs',
              WorldManifestPath: './world-manifest.json',
              StepTimeoutMs: 90_000,
            }
          : l,
      ),
    };

    const plan = BuildEstateCertPlan({
      Ref: 'v6.3.0-edge.7',
      GitSha: 'deadbeef',
      Tier: 'lts',
      Dialects: ParseDialects('mssql,postgres'),
      BenchEnabled: true,
      Dag: dagWithSeed,
      SelectedApps: ['bizapps-orders'],
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    expect(plan.Layers.map((l) => l.AppSlug)).toEqual(['core-mj', 'bizapps-common', 'bizapps-orders']);
    const common = plan.Layers.find((l) => l.AppSlug === 'bizapps-common')!;
    expect(common.ReleaseAction).toBe('skip-release');
    expect(common.TestAction).toBe('run-full-tests');
    expect(common.NoTeardown).toBe(true);
    expect(common.BenchConfig).toEqual({ Enabled: true, RunsPerTier: 3 });

    const pgIt = common.Steps.find((s) => s.Dialect === 'postgres' && s.Kind === 'integration-tests')!;
    expect(pgIt.Env.DB_PLATFORM).toBe('postgresql');
    expect(pgIt.Env.DB_DIALECT).toBeUndefined();
    expect(pgIt.Env.PG_HOST).toBe('pg.test');
    expect(pgIt.Env.MJ_ESTATE_CERTIFICATION).toBe('1');
    expect(pgIt.Env.MJ_IT_NO_TEARDOWN).toBe('1');
    expect(pgIt.Env.MJ_INTEGRATION_TEST).toBe('1');
    expect(pgIt.TimeoutMs).toBe(120_000);
    expect(pgIt.Command).toBe('mj');
    expect(pgIt.Args).toEqual(['test', 'suite', '--name', 'bizapps-common Integration Tests', '--format', 'json']);

    const mssqlBench = common.Steps.find((s) => s.Dialect === 'mssql' && s.Kind === 'benchmark')!;
    expect(mssqlBench.Env.DB_PLATFORM).toBe('sqlserver');
    expect(mssqlBench.Env.MJ_INTEGRATION_TEST).toBe('1');
    expect(mssqlBench.Repetitions).toBe(3);
    expect(mssqlBench.TimeoutMs).toBe(120_000);
    expect(mssqlBench.Args).toEqual([
      'test',
      'benchmark',
      '--suite',
      'bizapps-common Performance Benchmarks',
      '--db-engine',
      'sqlserver',
      '--format',
      'json',
    ]);

    const coreSeed = plan.Layers[0].Steps.find((s) => s.Dialect === 'mssql' && s.Kind === 'world-seed')!;
    expect(coreSeed.Command).toBe(process.execPath);
    expect(coreSeed.Args).toEqual(['./seed-core.mjs']);
    expect(coreSeed.TimeoutMs).toBe(90_000);
    expect(coreSeed.Env.WORLD_MANIFEST_PATH).toBe('./world-manifest.json');
    expect(coreSeed.Env.MJ_WORLD_MANIFEST_PATH).toBe('./world-manifest.json');

    const coreUi = plan.Layers[0].Steps.find((s) => s.Kind === 'ui-regression')!;
    const resolvedCoreManifest = path.resolve('./world-manifest.json');
    expect(coreUi.Env.WORLD_MANIFEST_DIR).toBeUndefined();
    expect(coreUi.Env.MJ_WORLD_MANIFEST_PATH).toBe(resolvedCoreManifest);
    expect(coreUi.Env.WORLD_MANIFEST_PATH).toBe('/app/world-manifest/world-manifest.json');

    const ordersUi = plan.Layers[2].Steps.find((s) => s.Kind === 'ui-regression')!;
    expect(ordersUi.Args).toEqual([
      'test',
      'regression',
      'up',
      '--suite',
      'bizapps-orders Regression Suite',
      '--wait-for',
      'test-runner',
    ]);

    // Default DAG only references suites shipped in core MJ metadata and rejects --bench with no benchmark suite
    expect(DEFAULT_ESTATE_DAG.Layers.map((l) => l.AppSlug)).toEqual(['core-mj']);
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: 'abc123',
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: true,
        Dag: DEFAULT_ESTATE_DAG,
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/--bench was requested.*BenchmarkSuiteName/);

    const defaultPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: DEFAULT_ESTATE_DAG,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    expect(defaultPlan.Layers[0].Steps.some((s) => s.Kind === 'benchmark')).toBe(false);
    const defaultIt = defaultPlan.Layers[0].Steps.find((s) => s.Kind === 'integration-tests')!;
    expect(defaultIt.Args).toEqual(['test', 'suite', '--name', 'Integration Tests — Deterministic', '--format', 'json']);
    expect(defaultIt.Env.MJ_INTEGRATION_TEST).toBe('1');
    expect(defaultIt.TimeoutMs).toBe(DEFAULT_STEP_TIMEOUT_MS);
    const defaultUi = defaultPlan.Layers[0].Steps.find((s) => s.Kind === 'ui-regression')!;
    expect(defaultUi.KillGraceMs).toBe(90_000);
    expect(defaultUi.KillGraceMs).toBe(DEFAULT_COMPOSE_KILL_GRACE_MS);
    expect(defaultUi.Args).toEqual([
      'test',
      'regression',
      'up',
      '--suite',
      'MJ Explorer Regression Suite',
      '--wait-for',
      'test-runner',
    ]);
  });

  it('maps edge vs lts tier bench config (k=2 vs k=3) and validates dialects', () => {
    expect(BuildBenchConfig('edge', true)).toEqual({ Enabled: true, RunsPerTier: 2 });
    expect(BuildBenchConfig('lts', true)).toEqual({ Enabled: true, RunsPerTier: 3 });
    expect(ParseDialects('mssql')).toEqual(['mssql']);
    expect(ParseDialects('mssql, postgres, mssql')).toEqual(['mssql', 'postgres']);
    expect(() => ParseDialects('oracle')).toThrow(/Unsupported dialect/);
  });

  it('uses Math.max(DefaultKillGraceMs, DEFAULT_COMPOSE_KILL_GRACE_MS) for ui-regression unless overridden on the layer', () => {
    expect(DEFAULT_COMPOSE_KILL_GRACE_MS).toBe(90_000);

    const lowerDefaultPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: { ...DEFAULT_ESTATE_DAG, DefaultKillGraceMs: 5_000 },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    expect(lowerDefaultPlan.Layers[0].Steps.find((s) => s.Kind === 'integration-tests')!.KillGraceMs).toBe(5_000);
    expect(lowerDefaultPlan.Layers[0].Steps.find((s) => s.Kind === 'ui-regression')!.KillGraceMs).toBe(90_000);

    const higherDefaultPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: { ...DEFAULT_ESTATE_DAG, DefaultKillGraceMs: 120_000 },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    expect(higherDefaultPlan.Layers[0].Steps.find((s) => s.Kind === 'ui-regression')!.KillGraceMs).toBe(120_000);

    const layerOverridePlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: {
        SchemaVersion: 1,
        DefaultKillGraceMs: 120_000,
        Layers: [{ ...DEFAULT_ESTATE_DAG.Layers[0], KillGraceMs: 15_000 }],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    expect(layerOverridePlan.Layers[0].Steps.find((s) => s.Kind === 'ui-regression')!.KillGraceMs).toBe(15_000);
  });

  it('produces deterministic SHA-256 receipt hashes and composes validated world-manifest.json in dry-run mode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-'));
    tempDirs.push(dir);
    const coreManifestPath = join(dir, 'core-manifest.json');
    const commonManifestPath = join(dir, 'common-manifest.json');
    const manifestPath = join(dir, 'world-manifest.json');
    const receiptPath = join(dir, 'release-cert-receipt.json');

    await writeFile(
      coreManifestPath,
      JSON.stringify(makeLayerManifest('core-mj', [], 'world.mj.queries.core', '22222222-2222-4222-8222-222222222222')),
      'utf8',
    );
    await writeFile(
      commonManifestPath,
      JSON.stringify(makeLayerManifest('bizapps-common', ['core-mj'], 'world.common.people.alice', '33333333-3333-4333-8333-333333333333')),
      'utf8',
    );

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: MULTI_LAYER_DAG,
      SelectedApps: ['bizapps-common'],
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const layerManifestPaths = {
      'core-mj': coreManifestPath,
      'bizapps-common': commonManifestPath,
    };
    const r1 = await ExecuteEstateCertPlan(plan, {
      DryRun: true,
      ManifestOutPath: manifestPath,
      ReceiptOutPath: receiptPath,
      LayerManifestPaths: layerManifestPaths,
    });
    const r2 = await ExecuteEstateCertPlan(plan, { DryRun: true });
    expect(r1.OverallStatus).toBe('planned');
    expect(r1.ProvisioningSkipped).toBe(false);
    expect(r1.UsedLayerOverrides).toBe(false);
    expect(r1.OverriddenLayers).toEqual([]);
    expect(r1.ReceiptHash).toBe(r2.ReceiptHash);
    expect(r1.ReceiptHash).toMatch(/^[a-f0-9]{64}$/);

    const { ReceiptHash: _h, ...withoutHash } = r1;
    expect(ComputeReceiptHash(withoutHash)).toBe(r1.ReceiptHash);

    const diskManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const validation = ValidateWorldManifest(diskManifest);
    expect(validation.Valid).toBe(true);
    expect(diskManifest.Layers).toHaveLength(2);
    expect(diskManifest.Identities.admin.UserId).toBe('11111111-1111-4111-8111-111111111111');
    expect(Object.keys(diskManifest.Records).sort()).toEqual([
      'world.common.people.alice',
      'world.mj.queries.core',
    ]);

    const diskReceipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(diskReceipt.ReceiptHash).toBe(r1.ReceiptHash);
  });

  it('never certifies non-dry-run as passed without a StepRunner (runner and CLI level)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-norunner-'));
    tempDirs.push(dir);
    const receiptPath = join(dir, 'release-cert-receipt.json');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: MULTI_LAYER_DAG,
      SelectedApps: ['core-mj'],
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      ReceiptOutPath: receiptPath,
    });
    expect(receipt.OverallStatus).toBe('failed');
    expect(receipt.Layers[0].StepResults.every((s) => s.Status === 'skipped')).toBe(true);
    const diskReceipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(diskReceipt.OverallStatus).toBe('failed');

    // Exercise the CLI command class directly with no StepRunner
    class NoRunnerEstateCertify extends TestEstateCertify {
      protected override createStepRunner(): EstateStepRunner | undefined {
        return undefined;
      }
    }
    const cliReceiptPath = join(dir, 'cli-receipt.json');
    const config = await Config.load();
    const cmd = new NoRunnerEstateCertify(['--ref=HEAD', '--tier=edge', '--dialects=mssql', `--receipt-out=${cliReceiptPath}`], config);
    vi.spyOn(cmd, 'log').mockImplementation(() => undefined);
    const exitError = new Error('OCLIF_EXIT_1');
    const exitSpy = vi.spyOn(cmd, 'exit').mockImplementation(((code?: number) => {
      expect(code).toBe(1);
      throw exitError;
    }) as never);

    await expect(cmd.run()).rejects.toThrow('OCLIF_EXIT_1');
    expect(exitSpy).toHaveBeenCalledWith(1);
    const cliDiskReceipt = JSON.parse(await readFile(cliReceiptPath, 'utf8'));
    expect(cliDiskReceipt.OverallStatus).toBe('failed');
  });

  it('never rolls up skipped step results to passed', async () => {
    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: MULTI_LAYER_DAG,
      SelectedApps: ['core-mj'],
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      StepRunner: async () => ({ Status: 'skipped', DurationMs: 1, ErrorMessage: 'env missing' }),
    });
    expect(receipt.OverallStatus).toBe('failed');
    expect(receipt.Layers[0].Status).toBe('skipped');
  });

  it('writes a failed receipt even when a step fails mid-run and skips downstream steps', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-fail-'));
    tempDirs.push(dir);
    const receiptPath = join(dir, 'release-cert-receipt.json');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      SkipProvision: true,
      Dag: MULTI_LAYER_DAG,
      SelectedApps: ['bizapps-common'],
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const executed: string[] = [];
    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      ReceiptOutPath: receiptPath,
      StepRunner: async (step) => {
        executed.push(step.StepId);
        if (step.StepId === 'core-mj:mssql:integration-tests') {
          return { Status: 'failed', DurationMs: 42, ErrorMessage: 'IT failure' };
        }
        return { Status: 'passed', DurationMs: 10 };
      },
    });

    expect(receipt.OverallStatus).toBe('failed');
    expect(receipt.ProvisioningSkipped).toBe(true);
    expect(executed).toEqual(['core-mj:mssql:integration-tests']);
    expect(receipt.Layers[1].StepResults.every((s) => s.Status === 'skipped')).toBe(true);
    const failedStep = receipt.Layers[0].StepResults.find((s) => s.StepId === 'core-mj:mssql:integration-tests')!;
    expect(failedStep.Error).toBe('IT failure');
    expect(failedStep.ErrorMessage).toBe('IT failure');

    const diskReceipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(diskReceipt.OverallStatus).toBe('failed');
    expect(diskReceipt.ReceiptHash).toBe(BuildEstateCertReceipt(plan, receipt.Layers, receipt.UiRegressionStatus, 'failed').ReceiptHash);
  });

  it('always writes a failed SHA-bound receipt when manifest composition fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-manifest-fail-'));
    tempDirs.push(dir);
    const missingManifestPath = join(dir, 'does-not-exist-manifest.json');
    const manifestOutPath = join(dir, 'world-manifest.json');
    const receiptPath = join(dir, 'release-cert-receipt.json');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: DEFAULT_ESTATE_DAG,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      ManifestOutPath: manifestOutPath,
      ReceiptOutPath: receiptPath,
      LayerManifestPaths: { 'core-mj': missingManifestPath },
      StepRunner: async () => ({ Status: 'passed', DurationMs: 5 }),
    });

    expect(receipt.OverallStatus).toBe('failed');
    expect(receipt.ManifestError).toContain('does-not-exist-manifest.json');
    const { ReceiptHash: _h, ...withoutHash } = receipt;
    expect(ComputeReceiptHash(withoutHash)).toBe(receipt.ReceiptHash);

    const diskReceipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(diskReceipt.OverallStatus).toBe('failed');
    expect(diskReceipt.ManifestError).toBe(receipt.ManifestError);
    expect(diskReceipt.ReceiptHash).toBe(receipt.ReceiptHash);
  });

  it('CreateDefaultEstateStepRunner streams stdio, captures stderr tail, and kills process group on timeout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-exec-'));
    tempDirs.push(dir);
    const scriptPath = join(dir, 'check-env.mjs');
    await writeFile(
      scriptPath,
      "console.log('step-stdout'); if (process.env.DB_PLATFORM !== 'postgresql' || process.env.MJ_ESTATE_CERTIFICATION !== '1') { console.error('bad env'); process.exit(2); }\n",
      'utf8',
    );

    let capturedStdout = '';
    let capturedStderr = '';
    const stdoutSink = new Writable({
      write(chunk, _enc, cb) {
        capturedStdout += chunk.toString();
        cb();
      },
    });
    const stderrSink = new Writable({
      write(chunk, _enc, cb) {
        capturedStderr += chunk.toString();
        cb();
      },
    });

    const runner = CreateDefaultEstateStepRunner({
      Cwd: dir,
      Stdout: stdoutSink,
      Stderr: stderrSink,
      KillGraceMs: 200,
    });
    const passRes = await runner({
      StepId: 'core-mj:postgres:world-seed',
      Kind: 'world-seed',
      AppSlug: 'core-mj',
      Dialect: 'postgres',
      NoTeardown: true,
      Command: process.execPath,
      Args: [scriptPath],
      CommandPreview: `node ${scriptPath}`,
      Env: { DB_PLATFORM: 'postgresql', MJ_ESTATE_CERTIFICATION: '1', MJ_IT_NO_TEARDOWN: '1' },
    });
    expect(passRes.Status).toBe('passed');
    expect(capturedStdout).toContain('step-stdout');

    const failRes = await runner({
      StepId: 'core-mj:mssql:world-seed',
      Kind: 'world-seed',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: process.execPath,
      Args: [scriptPath],
      CommandPreview: `node ${scriptPath}`,
      Env: { DB_PLATFORM: 'sqlserver', MJ_ESTATE_CERTIFICATION: '1', MJ_IT_NO_TEARDOWN: '1' },
    });
    expect(failRes.Status).toBe('failed');
    expect(failRes.ErrorMessage).toContain('bad env');
    expect(capturedStderr).toContain('bad env');

    // Timeout kills the whole process group (including grandchild process)
    const childPidFile = join(dir, 'grandchild.pid');
    const timeoutScript = join(dir, 'spawn-grandchild.mjs');
    await writeFile(
      timeoutScript,
      [
        "import { spawn } from 'node:child_process';",
        "import { writeFileSync } from 'node:fs';",
        `const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });`,
        `writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid));`,
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      'utf8',
    );
    const timeoutRes = await runner({
      StepId: 'core-mj:mssql:timeout-test',
      Kind: 'world-seed',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: process.execPath,
      Args: [timeoutScript],
      TimeoutMs: 400,
      CommandPreview: `node ${timeoutScript}`,
      Env: {},
    });
    expect(timeoutRes.Status).toBe('failed');
    expect(timeoutRes.ErrorMessage).toContain('timed out after 400ms');
    expect(existsSync(childPidFile)).toBe(true);
    const grandchildPid = Number.parseInt((await readFile(childPidFile, 'utf8')).trim(), 10);
    await new Promise((r) => setTimeout(r, 150));
    let alive = true;
    try {
      process.kill(grandchildPid, 0);
    } catch {
      alive = false;
    }
    if (alive) {
      try {
        process.kill(grandchildPid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
    expect(alive).toBe(false);
  });

  it('CreateDefaultEstateStepRunner returns ExitCode 124 and SIGKILLs process group when timed-out child exits 0 on SIGTERM', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-sigterm0-'));
    tempDirs.push(dir);
    const childPidFile = join(dir, 'stubborn-grandchild.pid');
    const trapScript = join(dir, 'trap-sigterm-exit0.mjs');
    await writeFile(
      trapScript,
      [
        "import { spawn } from 'node:child_process';",
        "import { writeFileSync } from 'node:fs';",
        "const grandchild = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\"], { stdio: 'ignore' });",
        `writeFileSync(${JSON.stringify(childPidFile)}, String(grandchild.pid));`,
        "process.on('SIGTERM', () => process.exit(0));",
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      'utf8',
    );

    const runner = CreateDefaultEstateStepRunner({ Cwd: dir, KillGraceMs: 5_000 });
    const res = await runner({
      StepId: 'core-mj:mssql:timeout-exit0',
      Kind: 'world-seed',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: process.execPath,
      Args: [trapScript],
      TimeoutMs: 400,
      CommandPreview: `node ${trapScript}`,
      Env: {},
    });

    expect(res.Status).toBe('failed');
    expect(res.ExitCode).toBe(124);
    expect(res.ErrorMessage).toContain('timed out after 400ms');
    expect(existsSync(childPidFile)).toBe(true);
    const grandchildPid = Number.parseInt((await readFile(childPidFile, 'utf8')).trim(), 10);
    await new Promise((r) => setTimeout(r, 150));
    let alive = true;
    try {
      process.kill(grandchildPid, 0);
    } catch {
      alive = false;
    }
    if (alive) {
      try {
        process.kill(grandchildPid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
    expect(alive).toBe(false);
  });

  it('CreateDefaultEstateStepRunner drains child pipes and waits for graceful SIGTERM teardown before re-raising', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-sigfwd-'));
    tempDirs.push(dir);
    const noopScript = join(dir, 'noop.mjs');
    await writeFile(noopScript, 'process.exit(0);\n', 'utf8');

    const sigintBefore = process.listenerCount('SIGINT');
    const sigtermBefore = process.listenerCount('SIGTERM');
    const noopRunner = CreateDefaultEstateStepRunner({ Cwd: dir });
    const passRes = await noopRunner({
      StepId: 'core-mj:mssql:listener-cleanup',
      Kind: 'world-seed',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: process.execPath,
      Args: [noopScript],
      CommandPreview: `node ${noopScript}`,
      Env: {},
    });
    expect(passRes.Status).toBe('passed');
    expect(passRes.ExitCode).toBe(0);
    expect(process.listenerCount('SIGINT')).toBe(sigintBefore);
    expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore);

    // Run against TS source using injected SignalHooks so Vitest itself is never signaled
    const readyFile = join(dir, 'child-ready');
    const markerFile = join(dir, 'child-teardown-done');
    const childScript = join(dir, 'wait-sigterm-drain.mjs');
    await writeFile(
      childScript,
      [
        "import { writeFileSync } from 'node:fs';",
        'process.on(\'SIGTERM\', () => {',
        '  setTimeout(() => {',
        "    process.stderr.write('graceful-teardown-complete\\n');",
        `    writeFileSync(${JSON.stringify(markerFile)}, 'sigterm-drained');`,
        '    process.exit(0);',
        '  }, 1000);',
        '});',
        `writeFileSync(${JSON.stringify(readyFile)}, 'ready');`,
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      'utf8',
    );

    const listeners = new Map<NodeJS.Signals, () => void>();
    const events: string[] = [];
    let capturedStderr = '';
    const stderrSink = new Writable({
      write(chunk, _enc, cb) {
        capturedStderr += chunk.toString();
        cb();
      },
    });
    const signalHooks: EstateSignalHooks = {
      On: vi.fn((sig, handler) => {
        listeners.set(sig, handler);
      }),
      Off: vi.fn((sig) => {
        listeners.delete(sig);
      }),
      Reraise: vi.fn((sig) => {
        events.push(`reraise:${sig}:marker=${existsSync(markerFile)}:stderr=${capturedStderr.includes('graceful-teardown-complete')}`);
      }),
    };

    const runner = CreateDefaultEstateStepRunner({
      Cwd: dir,
      Stderr: stderrSink,
      TeardownGraceMs: 5_000,
      SignalHooks: signalHooks,
    });
    const runPromise = runner({
      StepId: 'core-mj:ui-regression',
      Kind: 'ui-regression',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: process.execPath,
      Args: [childScript],
      CommandPreview: 'node wait-sigterm-drain.mjs',
      Env: {},
    });

    const deadline = Date.now() + 5_000;
    while (!existsSync(readyFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(existsSync(readyFile)).toBe(true);

    const sigtermHandler = listeners.get('SIGTERM');
    expect(sigtermHandler).toBeDefined();
    sigtermHandler!();

    // Signal handlers must remain registered and Reraise must wait until child closes
    expect(listeners.has('SIGTERM')).toBe(true);
    expect(signalHooks.Reraise).not.toHaveBeenCalled();

    const outcome = await runPromise;
    expect(outcome.Status).toBe('failed');
    expect(outcome.ExitCode).toBe(143);
    expect(existsSync(markerFile)).toBe(true);
    expect(capturedStderr).toContain('graceful-teardown-complete');
    expect(signalHooks.Reraise).toHaveBeenCalledTimes(1);
    expect(signalHooks.Reraise).toHaveBeenCalledWith('SIGTERM');
    expect(events).toEqual(['reraise:SIGTERM:marker=true:stderr=true']);
    expect(listeners.size).toBe(0);
  }, 15_000);

  it('CreateDefaultEstateStepRunner escalates to SIGKILL and re-raises after TeardownGraceMs expires', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-sigkill-'));
    tempDirs.push(dir);
    const readyFile = join(dir, 'stubborn-ready');
    const stubbornScript = join(dir, 'ignore-sigterm.mjs');
    await writeFile(
      stubbornScript,
      [
        "import { writeFileSync } from 'node:fs';",
        "process.on('SIGTERM', () => {});",
        `writeFileSync(${JSON.stringify(readyFile)}, 'ready');`,
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      'utf8',
    );

    const listeners = new Map<NodeJS.Signals, () => void>();
    const signalHooks: EstateSignalHooks = {
      On: vi.fn((sig, handler) => {
        listeners.set(sig, handler);
      }),
      Off: vi.fn((sig) => {
        listeners.delete(sig);
      }),
      Reraise: vi.fn(),
    };
    const runner = CreateDefaultEstateStepRunner({
      Cwd: dir,
      TeardownGraceMs: 250,
      SignalHooks: signalHooks,
    });
    const runPromise = runner({
      StepId: 'core-mj:ui-regression',
      Kind: 'ui-regression',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: process.execPath,
      Args: [stubbornScript],
      CommandPreview: 'node ignore-sigterm.mjs',
      Env: {},
    });

    const deadline = Date.now() + 5_000;
    while (!existsSync(readyFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(existsSync(readyFile)).toBe(true);
    listeners.get('SIGTERM')!();

    const outcome = await runPromise;
    expect(outcome.Status).toBe('failed');
    expect(signalHooks.Reraise).toHaveBeenCalledTimes(1);
    expect(signalHooks.Reraise).toHaveBeenCalledWith('SIGTERM');
    expect(listeners.size).toBe(0);
  }, 10_000);

  it('CreateDefaultEstateStepRunner does not re-signal process group during timeout grace window and finishes teardown before re-raising', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-timeout-sig-'));
    tempDirs.push(dir);
    const sigFile = join(dir, 'received-signals.log');
    const markerFile = join(dir, 'timeout-teardown-done');
    const childScript = join(dir, 'timeout-then-parent-sig.mjs');
    await writeFile(
      childScript,
      [
        "import { appendFileSync, writeFileSync } from 'node:fs';",
        'let tearingDown = false;',
        'const record = (sig) => {',
        `  appendFileSync(${JSON.stringify(sigFile)}, sig + '\\n');`,
        '  if (tearingDown) return;',
        '  tearingDown = true;',
        '  setTimeout(() => {',
        "    process.stderr.write('timeout-grace-drained\\n');",
        `    writeFileSync(${JSON.stringify(markerFile)}, 'drained');`,
        '    process.exit(0);',
        '  }, 600);',
        '};',
        "process.on('SIGTERM', () => record('SIGTERM'));",
        "process.on('SIGINT', () => record('SIGINT'));",
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      'utf8',
    );

    const listeners = new Map<NodeJS.Signals, () => void>();
    const events: string[] = [];
    let capturedStderr = '';
    const stderrSink = new Writable({
      write(chunk, _enc, cb) {
        capturedStderr += chunk.toString();
        cb();
      },
    });
    const signalHooks: EstateSignalHooks = {
      On: vi.fn((sig, handler) => {
        listeners.set(sig, handler);
      }),
      Off: vi.fn((sig) => {
        listeners.delete(sig);
      }),
      Reraise: vi.fn((sig) => {
        events.push(`reraise:${sig}:marker=${existsSync(markerFile)}:stderr=${capturedStderr.includes('timeout-grace-drained')}`);
      }),
    };

    const runner = CreateDefaultEstateStepRunner({
      Cwd: dir,
      Stderr: stderrSink,
      KillGraceMs: 5_000,
      TeardownGraceMs: 5_000,
      SignalHooks: signalHooks,
    });
    const runPromise = runner({
      StepId: 'core-mj:ui-regression',
      Kind: 'ui-regression',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: process.execPath,
      Args: [childScript],
      TimeoutMs: 250,
      CommandPreview: 'node timeout-then-parent-sig.mjs',
      Env: {},
    });

    // Wait until timeout has fired and delivered the first SIGTERM to the child
    const deadline = Date.now() + 5_000;
    while (!existsSync(sigFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(existsSync(sigFile)).toBe(true);

    // Send parent SIGINT during the timeout grace window: must NOT re-signal the group
    listeners.get('SIGINT')!();
    expect(signalHooks.Reraise).not.toHaveBeenCalled();

    const outcome = await runPromise;
    expect(outcome.Status).toBe('failed');
    expect(outcome.ExitCode).toBe(130);
    const signals = (await readFile(sigFile, 'utf8')).trim().split('\n').filter(Boolean);
    expect(signals).toEqual(['SIGTERM']);
    expect(existsSync(markerFile)).toBe(true);
    expect(capturedStderr).toContain('timeout-grace-drained');
    expect(signalHooks.Reraise).toHaveBeenCalledTimes(1);
    expect(signalHooks.Reraise).toHaveBeenCalledWith('SIGINT');
    expect(events).toEqual(['reraise:SIGINT:marker=true:stderr=true']);
    expect(listeners.size).toBe(0);
  }, 15_000);

  it('ui-regression steps use compose-sized kill grace exceeding the short default grace on timeout', async () => {
    expect(DEFAULT_COMPOSE_KILL_GRACE_MS).toBe(90_000);
    expect(DEFAULT_COMPOSE_KILL_GRACE_MS).toBeGreaterThan(DEFAULT_KILL_GRACE_MS);

    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-compose-grace-'));
    tempDirs.push(dir);
    const markerFile = join(dir, 'compose-teardown-done');
    const slowTeardownScript = join(dir, 'slow-compose-teardown.mjs');
    const teardownWaitMs = DEFAULT_KILL_GRACE_MS + 400;
    await writeFile(
      slowTeardownScript,
      [
        "import { writeFileSync } from 'node:fs';",
        'process.on(\'SIGTERM\', () => {',
        `  setTimeout(() => {`,
        `    writeFileSync(${JSON.stringify(markerFile)}, 'compose-cleaned');`,
        '    process.exit(0);',
        `  }, ${teardownWaitMs});`,
        '});',
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      'utf8',
    );

    // No KillGraceMs override passed: ui-regression must automatically get DEFAULT_COMPOSE_KILL_GRACE_MS (>= 30s)
    const runner = CreateDefaultEstateStepRunner({ Cwd: dir });
    const res = await runner({
      StepId: 'core-mj:ui-regression',
      Kind: 'ui-regression',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: process.execPath,
      Args: [slowTeardownScript],
      TimeoutMs: 250,
      CommandPreview: 'node slow-compose-teardown.mjs',
      Env: {},
    });

    expect(res.Status).toBe('failed');
    expect(res.ExitCode).toBe(124);
    expect(res.ErrorMessage).toContain('timed out after 250ms');
    expect(existsSync(markerFile)).toBe(true);
  }, 15_000);

  it('RunComposeWaitFor follows down -v -> up -d -> ps -> logs -f -> wait -> down -v, dumps logs on failure, and propagates exit codes', async () => {
    const calls: string[] = [];
    const stoppedLogs = vi.fn();
    const runner: ComposeWaitForRunner = {
      Run: vi.fn(async (_cmd, args) => {
        calls.push(`run:${args.slice(-2).join(' ')}`);
        if (args.includes('wait')) {
          return 7;
        }
        return 0;
      }),
      Capture: vi.fn(async (_cmd, args) => {
        calls.push(`capture:${args.slice(-1)[0]}`);
        return { code: 0, stdout: 'container-id-123\n' };
      }),
      StartLogs: vi.fn((_cmd, args) => {
        calls.push(`logs:${args.slice(-3).join(' ')}`);
        return { Stop: stoppedLogs };
      }),
    };

    const code = await RunComposeWaitFor(['compose', '-f', 'docker-compose.test.yml'], 'test-runner', {}, runner);
    expect(code).toBe(7);
    expect(stoppedLogs).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      'run:down -v',
      'run:up -d',
      'capture:test-runner',
      'logs:logs -f --no-color',
      'run:wait test-runner',
      'run:down -v',
    ]);

    // Dumps compose logs before tearing down when test-runner was never created/started
    const noStartCalls: string[] = [];
    const noStartRunner: ComposeWaitForRunner = {
      Run: vi.fn(async (_cmd, args) => {
        noStartCalls.push(`run:${args.slice(-2).join(' ')}`);
        return 0;
      }),
      Capture: vi.fn(async (_cmd, args) => {
        noStartCalls.push(`capture:${args.slice(-1)[0]}`);
        return { code: 0, stdout: '' };
      }),
      StartLogs: vi.fn(() => ({ Stop: vi.fn() })),
    };
    const noStartCode = await RunComposeWaitFor(['compose'], 'test-runner', {}, noStartRunner);
    expect(noStartCode).toBe(1);
    expect(noStartCalls).toEqual([
      'run:down -v',
      'run:up -d',
      'capture:test-runner',
      'run:logs --no-color',
      'run:down -v',
    ]);

    // Dumps compose logs before tearing down when up -d fails
    const upFailCalls: string[] = [];
    const upFailRunner: ComposeWaitForRunner = {
      Run: vi.fn(async (_cmd, args) => {
        const key = `run:${args.slice(-2).join(' ')}`;
        upFailCalls.push(key);
        return args.includes('up') ? 2 : 0;
      }),
      Capture: vi.fn(async () => ({ code: 0, stdout: 'id' })),
      StartLogs: vi.fn(() => ({ Stop: vi.fn() })),
    };
    const upFailCode = await RunComposeWaitFor(['compose'], 'test-runner', {}, upFailRunner);
    expect(upFailCode).toBe(2);
    expect(upFailCalls).toEqual([
      'run:down -v',
      'run:up -d',
      'run:logs --no-color',
      'run:down -v',
    ]);
  });

  it('RunComposeWaitFor handles SIGINT and SIGTERM by stopping logs and running down -v once before exiting', async () => {
    for (const [signal, expectedExit] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
      const events: string[] = [];
      const listeners = new Map<'SIGINT' | 'SIGTERM', () => void>();
      let resolveWait!: (code: number) => void;
      const hooks: ComposeWaitForLifecycleHooks = {
        On: vi.fn((sig, listener) => {
          listeners.set(sig, listener);
        }),
        Off: vi.fn((sig) => {
          listeners.delete(sig);
        }),
        Exit: vi.fn((exitCode) => {
          events.push(`exit:${exitCode}`);
        }),
      };
      const runner: ComposeWaitForRunner = {
        Run: vi.fn(async (_cmd, args) => {
          const op = args.slice(-2).join(' ');
          events.push(`run:${op}`);
          if (args.includes('wait')) {
            return await new Promise<number>((r) => {
              resolveWait = r;
            });
          }
          return 0;
        }),
        Capture: vi.fn(async () => ({ code: 0, stdout: 'container-id-123\n' })),
        StartLogs: vi.fn(() => ({
          Stop: vi.fn(() => {
            events.push('logs:stop');
          }),
        })),
      };

      const runPromise = RunComposeWaitFor(['compose'], 'test-runner', {}, runner, hooks);
      while (!resolveWait) {
        await new Promise((r) => setTimeout(r, 5));
      }

      const handler = listeners.get(signal);
      expect(handler).toBeDefined();
      handler!();
      await new Promise((r) => setTimeout(r, 10));

      resolveWait(0);
      await runPromise;

      expect(events).toEqual([
        'run:down -v',
        'run:up -d',
        'run:wait test-runner',
        'logs:stop',
        'run:down -v',
        `exit:${expectedExit}`,
      ]);
      expect(listeners.size).toBe(0);
      expect(hooks.Exit).toHaveBeenCalledTimes(1);
      expect(hooks.Exit).toHaveBeenCalledWith(expectedExit);
    }
  });

  it('verifies --ref against HEAD and requires a clean tracked tree for non-dry-run', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-ref-'));
    tempDirs.push(dir);
    const config = await Config.load();

    const statusCalls: string[][] = [];
    const makeGit = (headSha: string, refMap: Record<string, string>, dirty = ''): GitRunner => (args) => {
      if (args[0] === 'rev-parse') {
        const target = args[2].replace(/\^\{commit\}$/, '');
        if (target === 'HEAD') {
          return headSha;
        }
        const resolved = refMap[target];
        if (!resolved) {
          throw new Error(`Needed a single revision`);
        }
        return resolved;
      }
      if (args[0] === 'status') {
        statusCalls.push([...args]);
        return dirty;
      }
      return '';
    };

    expect(() => ResolveGitCommit('no-such-ref', makeGit(TEST_SHA_A, {}))).toThrow(/Unable to resolve git ref 'no-such-ref'/);
    expect(VerifyRefAndWorkingTree('v1.0', true, makeGit(TEST_SHA_A, { 'v1.0': TEST_SHA_B }, ' M src/a.ts'))).toEqual({
      GitSha: TEST_SHA_B,
      CleanTree: false,
    });
    expect(VerifyRefAndWorkingTree('v1.0', false, makeGit(TEST_SHA_A, { 'v1.0': TEST_SHA_B })).ErrorMessage).toContain('does not match HEAD');
    expect(VerifyRefAndWorkingTree('v1.0', false, makeGit(TEST_SHA_A, { 'v1.0': TEST_SHA_A }, ' M src/a.ts')).ErrorMessage).toContain('not clean');
    expect(VerifyRefAndWorkingTree('v1.0', false, makeGit(TEST_SHA_A, { 'v1.0': TEST_SHA_A }, '?? src/new.test.ts')).ErrorMessage).toContain('not clean');
    expect(VerifyRefAndWorkingTree('v1.0', false, makeGit(TEST_SHA_A, { 'v1.0': TEST_SHA_A })).ErrorMessage).toBeUndefined();
    expect(statusCalls.every((args) => !args.includes('--untracked-files=no'))).toBe(true);

    // CLI writes failed receipt for unknown ref, mismatched ref, and dirty tree
    for (const testCase of [
      { name: 'unknown', ref: 'does-not-exist', git: makeGit(TEST_SHA_A, {}), expectedError: 'Unable to resolve git ref' },
      { name: 'mismatch', ref: 'other-ref', git: makeGit(TEST_SHA_A, { 'other-ref': TEST_SHA_B }), expectedError: 'does not match HEAD' },
      { name: 'dirty', ref: 'HEAD', git: makeGit(TEST_SHA_A, { HEAD: TEST_SHA_A }, ' M dirty.ts'), expectedError: 'not clean' },
      { name: 'untracked', ref: 'HEAD', git: makeGit(TEST_SHA_A, { HEAD: TEST_SHA_A }, '?? metadata/new.json'), expectedError: 'not clean' },
    ]) {
      class TestGitCmd extends TestEstateCertify {
        protected override createGitRunner(): GitRunner {
          return testCase.git;
        }
        protected override createStepRunner(): EstateStepRunner | undefined {
          return async () => ({ Status: 'passed', DurationMs: 1 });
        }
      }
      const receiptPath = join(dir, `${testCase.name}-receipt.json`);
      const cmd = new TestGitCmd([`--ref=${testCase.ref}`, '--tier=edge', '--dialects=mssql', `--receipt-out=${receiptPath}`], config);
      vi.spyOn(cmd, 'log').mockImplementation(() => undefined);
      const exitErr = new Error(`EXIT_${testCase.name}`);
      vi.spyOn(cmd, 'exit').mockImplementation((() => {
        throw exitErr;
      }) as never);

      await expect(cmd.run()).rejects.toThrow(`EXIT_${testCase.name}`);
      const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
      expect(receipt.OverallStatus).toBe('failed');
      expect(receipt.VerificationError).toContain(testCase.expectedError);
    }
  });

  it('exposes --concurrency and --repos-dir flags and validates concurrency', () => {
    expect(Object.keys(TestEstateCertify.flags)).toEqual(
      expect.arrayContaining(['concurrency', 'repos-dir']),
    );
    expect(ParseConcurrency()).toBe(DEFAULT_ESTATE_CONCURRENCY);
    expect(ParseConcurrency(2)).toBe(2);
    expect(ParseConcurrency('3')).toBe(3);
    expect(() => ParseConcurrency(0)).toThrow(/Invalid concurrency/);
    expect(() => ParseConcurrency(-1)).toThrow(/Invalid concurrency/);
    expect(() => ParseConcurrency('2.5')).toThrow(/Invalid concurrency/);
  });

  it('discovers OpenApp DAG from mj-app.json object maps across levels 0..7 and fails closed on invalid input', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-discover-'));
    tempDirs.push(dir);

    const writeApp = async (slug: string, dependencies?: Record<string, { version: string; repository?: string }>) => {
      const repoDir = join(dir, slug);
      await mkdir(repoDir, { recursive: true });
      const manifest: Record<string, unknown> = {
        name: slug,
        repository: `https://github.com/MemberJunction/${slug}`,
      };
      if (dependencies !== undefined) {
        manifest.dependencies = dependencies;
      }
      await writeFile(join(repoDir, 'mj-app.json'), JSON.stringify(manifest, null, 2), 'utf8');
    };

    const dep = (name: string) => ({ [name]: { version: '>=7.0.0 <8.0.0', repository: `https://github.com/MemberJunction/${name}` } });
    // Real 24-BizApp topology spanning Levels 0..7 (Level 1 omits dependencies field)
    await writeApp('mj-bizapps-common');
    await writeApp('mj-bizapps-sonar');
    await writeApp('mj-bizapps-contact-center', dep('mj-bizapps-common'));
    await writeApp('mj-bizapps-tasks', dep('mj-bizapps-common'));
    await writeApp('mj-bizapps-voting', dep('mj-bizapps-common'));
    await writeApp('mj-secure-messaging', dep('mj-bizapps-common'));
    await writeApp('mj-bizapps-accounting', dep('mj-bizapps-tasks'));
    await writeApp('mj-bizapps-collaboration', dep('mj-secure-messaging'));
    await writeApp('mj-bizapps-forms', dep('mj-bizapps-tasks'));
    await writeApp('mj-bizapps-issues', dep('mj-bizapps-tasks'));
    await writeApp('mj-bizapps-planning', dep('mj-bizapps-tasks'));
    await writeApp('mj-bizapps-referrals', dep('mj-bizapps-contact-center'));
    await writeApp('mj-bizapps-tasks-github', dep('mj-bizapps-tasks'));
    await writeApp('mj-bizapps-caliber', dep('mj-bizapps-issues'));
    await writeApp('mj-bizapps-community', dep('mj-bizapps-collaboration'));
    await writeApp('mj-bizapps-fpna', dep('mj-bizapps-accounting'));
    await writeApp('mj-bizapps-orders', dep('mj-bizapps-accounting'));
    await writeApp('mj-committees', dep('mj-bizapps-collaboration'));
    await writeApp('mj-bizapps-ats', dep('mj-bizapps-orders'));
    await writeApp('mj-bizapps-contracts', dep('mj-bizapps-orders'));
    await writeApp('mj-bizapps-credentialing', dep('mj-bizapps-community'));
    await writeApp('mj-bizapps-marketplace', dep('mj-bizapps-orders'));
    await writeApp('mj-bizapps-sales', dep('mj-bizapps-contracts'));
    await writeApp('mj-bizapps-marketing', dep('mj-bizapps-sales'));
    // Non-app sibling directory without mj-app.json is ignored when scanning ReposDir
    await mkdir(join(dir, 'docs-only'), { recursive: true });

    const dag = await DiscoverOpenAppDagFromRepos({ ReposDir: dir });
    const levels = GroupEstateLayersIntoLevels(dag.Layers).map((lvl) => lvl.map((l) => l.AppSlug));
    expect(levels).toEqual([
      ['core-mj'],
      ['mj-bizapps-common', 'mj-bizapps-sonar'],
      ['mj-bizapps-contact-center', 'mj-bizapps-tasks', 'mj-bizapps-voting', 'mj-secure-messaging'],
      [
        'mj-bizapps-accounting',
        'mj-bizapps-collaboration',
        'mj-bizapps-forms',
        'mj-bizapps-issues',
        'mj-bizapps-planning',
        'mj-bizapps-referrals',
        'mj-bizapps-tasks-github',
      ],
      ['mj-bizapps-caliber', 'mj-bizapps-community', 'mj-bizapps-fpna', 'mj-bizapps-orders', 'mj-committees'],
      ['mj-bizapps-ats', 'mj-bizapps-contracts', 'mj-bizapps-credentialing', 'mj-bizapps-marketplace'],
      ['mj-bizapps-sales'],
      ['mj-bizapps-marketing'],
    ]);

    // Reject array dependencies (must be object map), missing name, unknown dep, and cycles
    expect(() => ParseOpenAppManifestJson('{"name":"bad","dependencies":["a"]}', 'bad.json')).toThrow(/object map/);
    expect(() => ParseOpenAppManifestJson('{"dependencies":{}}', 'noname.json')).toThrow(/non-empty string/);
    expect(() =>
      BuildOpenAppDagFromManifests([{ AppSlug: 'orphan', Dependencies: ['missing-app'] }]),
    ).toThrow(/unknown app 'missing-app'/);
    expect(() =>
      BuildOpenAppDagFromManifests([
        { AppSlug: 'cyc-a', Dependencies: ['cyc-b'] },
        { AppSlug: 'cyc-b', Dependencies: ['cyc-a'] },
      ]),
    ).toThrow(/Cycle detected/);
  });

  it('executes same-level apps concurrently via Promise.all barrier, enforces strict level barriers, and forwards composed upstream WorldManifest UUIDs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-parallel-'));
    tempDirs.push(dir);
    const coreId = '11111111-1111-4111-8111-111111111111';
    const commonId = '22222222-2222-4222-8222-222222222222';
    const ordersId = '33333333-3333-4333-8333-333333333333';
    const billingId = '44444444-4444-4444-8444-444444444444';
    const salesId = '55555555-5555-4555-8555-555555555555';

    const corePath = join(dir, 'core.json');
    const commonPath = join(dir, 'common.json');
    const ordersPath = join(dir, 'orders.json');
    const billingPath = join(dir, 'billing.json');
    const salesPath = join(dir, 'sales.json');
    const manifestOutPath = join(dir, 'composed-world-manifest.json');
    const receiptOutPath = join(dir, 'release-cert-receipt.json');

    await writeFile(corePath, JSON.stringify(makeLayerManifest('core-mj', [], 'world.mj.core', coreId)), 'utf8');
    await writeFile(commonPath, JSON.stringify(makeLayerManifest('bizapps-common', ['core-mj'], 'world.common.base', commonId)), 'utf8');
    await writeFile(ordersPath, JSON.stringify(makeLayerManifest('bizapps-orders', ['bizapps-common'], 'world.orders.one', ordersId)), 'utf8');
    await writeFile(billingPath, JSON.stringify(makeLayerManifest('bizapps-billing', ['bizapps-common'], 'world.billing.one', billingId)), 'utf8');
    await writeFile(salesPath, JSON.stringify(makeLayerManifest('bizapps-sales', ['bizapps-orders', 'bizapps-billing'], 'world.sales.one', salesId)), 'utf8');

    const parallelDag: EstateDagConfig = {
      SchemaVersion: 1,
      Layers: [
        { AppSlug: 'core-mj', Layer: 0, DependsOn: [], HasNewCommitsSincePriorEdge: true, SuiteNames: ['core-it'], DbDatabase: 'mj_cert_core' },
        { AppSlug: 'bizapps-common', Layer: 1, DependsOn: ['core-mj'], HasNewCommitsSincePriorEdge: false, SuiteNames: ['common-it'], DbDatabase: 'mj_cert_common' },
        { AppSlug: 'bizapps-orders', Layer: 2, DependsOn: ['bizapps-common'], HasNewCommitsSincePriorEdge: true, SuiteNames: ['orders-it'], DbDatabase: 'mj_cert_orders' },
        { AppSlug: 'bizapps-billing', Layer: 2, DependsOn: ['bizapps-common'], HasNewCommitsSincePriorEdge: false, SuiteNames: ['billing-it'], DbDatabase: 'mj_cert_billing' },
        { AppSlug: 'bizapps-sales', Layer: 3, DependsOn: ['bizapps-orders', 'bizapps-billing'], HasNewCommitsSincePriorEdge: true, SuiteNames: ['sales-it'], DbDatabase: 'mj_cert_sales' },
      ],
    };

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      SkipProvision: true,
      Dag: parallelDag,
      Concurrency: 2,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    expect(plan.Concurrency).toBe(2);
    expect(plan.Levels.map((lvl) => lvl.map((l) => l.AppSlug))).toEqual([
      ['core-mj'],
      ['bizapps-common'],
      ['bizapps-billing', 'bizapps-orders'],
      ['bizapps-sales'],
    ]);

    // Unchanged apps still run full tests
    const commonPlanned = plan.Layers.find((l) => l.AppSlug === 'bizapps-common')!;
    expect(commonPlanned.ReleaseAction).toBe('skip-release');
    expect(commonPlanned.TestAction).toBe('run-full-tests');
    const billingPlanned = plan.Layers.find((l) => l.AppSlug === 'bizapps-billing')!;
    expect(billingPlanned.ReleaseAction).toBe('skip-release');
    expect(billingPlanned.TestAction).toBe('run-full-tests');

    // Async barrier proving bizapps-billing and bizapps-orders overlap concurrently
    const level2Arrived = new Set<string>();
    let releaseLevel2!: () => void;
    const level2Barrier = new Promise<void>((r) => {
      releaseLevel2 = r;
    });
    const completedOrder: string[] = [];
    let salesSawRecords: string[] = [];
    let salesDiskManifestRecords: Record<string, { Id: string }> = {};
    let level2UpstreamIds: Record<string, string> = {};
    let maxInFlight = 0;
    let inFlight = 0;

    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      ManifestOutPath: manifestOutPath,
      ReceiptOutPath: receiptOutPath,
      LayerManifestPaths: {
        'core-mj': corePath,
        'bizapps-common': commonPath,
        'bizapps-orders': ordersPath,
        'bizapps-billing': billingPath,
        'bizapps-sales': salesPath,
      },
      StepRunner: async (step, ctx) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (step.AppSlug === 'bizapps-billing' || step.AppSlug === 'bizapps-orders') {
            // Level 0 and Level 1 MUST already be finished and merged into UpstreamManifest
            expect(completedOrder).toEqual(['core-mj', 'bizapps-common']);
            expect(ctx?.LevelIndex).toBe(2);
            level2UpstreamIds = {
              core: ctx?.UpstreamManifest?.Records['world.mj.core']?.Id ?? '',
              common: ctx?.UpstreamManifest?.Records['world.common.base']?.Id ?? '',
            };
            level2Arrived.add(step.AppSlug);
            if (level2Arrived.size === 2) {
              releaseLevel2();
            }
            // If runner were sequential instead of parallel, this await would time out / deadlock!
            await Promise.race([
              level2Barrier,
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('Level 2 nodes did not run concurrently!')), 2_000),
              ),
            ]);
          }
          if (step.AppSlug === 'bizapps-sales') {
            expect(ctx?.LevelIndex).toBe(3);
            expect(completedOrder).toContain('core-mj');
            expect(completedOrder).toContain('bizapps-common');
            expect(completedOrder).toContain('bizapps-billing');
            expect(completedOrder).toContain('bizapps-orders');
            salesSawRecords = Object.keys(ctx?.UpstreamManifest?.Records ?? {}).sort();
            const diskText = await readFile(step.Env.WORLD_MANIFEST_PATH, 'utf8');
            salesDiskManifestRecords = (JSON.parse(diskText) as WorldManifest).Records;
          }
          completedOrder.push(step.AppSlug);
          return { Status: 'passed', DurationMs: 5 };
        } finally {
          inFlight -= 1;
        }
      },
    });

    expect(receipt.OverallStatus).toBe('passed');
    expect(receipt.Concurrency).toBe(2);
    expect(maxInFlight).toBe(2);
    expect(level2UpstreamIds).toEqual({ core: coreId, common: commonId });
    expect(salesSawRecords).toEqual([
      'world.billing.one',
      'world.common.base',
      'world.mj.core',
      'world.orders.one',
    ]);
    expect(salesDiskManifestRecords['world.orders.one'].Id).toBe(ordersId);
    expect(salesDiskManifestRecords['world.billing.one'].Id).toBe(billingId);
    expect(receipt.Levels.map((lvl) => lvl.map((l) => l.AppSlug))).toEqual([
      ['core-mj'],
      ['bizapps-common'],
      ['bizapps-billing', 'bizapps-orders'],
      ['bizapps-sales'],
    ]);

    const diskReceipt = JSON.parse(await readFile(receiptOutPath, 'utf8'));
    expect(diskReceipt.Levels).toHaveLength(4);
    expect(diskReceipt.ReceiptHash).toBe(receipt.ReceiptHash);

    // Concurrency: 1 enforces strictly serial execution (maxInFlight === 1)
    let serialInFlight = 0;
    let serialMaxInFlight = 0;
    const serialReceipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      Concurrency: 1,
      StepRunner: async () => {
        serialInFlight += 1;
        serialMaxInFlight = Math.max(serialMaxInFlight, serialInFlight);
        await new Promise((r) => setTimeout(r, 15));
        serialInFlight -= 1;
        return { Status: 'passed', DurationMs: 15 };
      },
    });
    expect(serialReceipt.OverallStatus).toBe('passed');
    expect(serialMaxInFlight).toBe(1);
  });

  it('fails closed at a level barrier on cross-layer duplicate UUID conflict and skips downstream levels', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-uuid-barrier-'));
    tempDirs.push(dir);
    const sharedUuid = '99999999-9999-4999-8999-999999999999';
    const corePath = join(dir, 'core.json');
    const ordersPath = join(dir, 'orders.json');
    const billingPath = join(dir, 'billing.json');
    const manifestOutPath = join(dir, 'composed.json');

    await writeFile(corePath, JSON.stringify(makeLayerManifest('core-mj', [], 'world.mj.core', '11111111-1111-4111-8111-111111111111')), 'utf8');
    await writeFile(ordersPath, JSON.stringify(makeLayerManifest('bizapps-orders', ['core-mj'], 'world.orders.a', sharedUuid)), 'utf8');
    await writeFile(billingPath, JSON.stringify(makeLayerManifest('bizapps-billing', ['core-mj'], 'world.billing.b', sharedUuid.toUpperCase())), 'utf8');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Concurrency: 2,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          { AppSlug: 'bizapps-orders', Layer: 1, DependsOn: ['core-mj'], Repo: 'https://github.com/MemberJunction/bizapps-orders', SuiteNames: ['orders-it'] },
          { AppSlug: 'bizapps-billing', Layer: 1, DependsOn: ['core-mj'], Repo: 'https://github.com/MemberJunction/bizapps-billing', SuiteNames: ['billing-it'] },
          { AppSlug: 'bizapps-sales', Layer: 2, DependsOn: ['bizapps-orders', 'bizapps-billing'], Repo: 'https://github.com/MemberJunction/bizapps-sales', SuiteNames: ['sales-it'] },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const executed: string[] = [];
    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      ManifestOutPath: manifestOutPath,
      LayerManifestPaths: {
        'core-mj': corePath,
        'bizapps-orders': ordersPath,
        'bizapps-billing': billingPath,
      },
      StepRunner: async (step) => {
        executed.push(step.AppSlug);
        return { Status: 'passed', DurationMs: 1 };
      },
    });

    expect(receipt.OverallStatus).toBe('failed');
    expect(receipt.ManifestError).toMatch(/Cross-layer UUID conflict/);
    expect(executed).not.toContain('bizapps-sales');
    const salesReceipt = receipt.Layers.find((l) => l.AppSlug === 'bizapps-sales')!;
    expect(salesReceipt.Status).toBe('skipped');
  });

  it('redacts secret-looking Env values when printing plan without mutating execution plan', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-redact-'));
    tempDirs.push(dir);
    const dagPath = join(dir, 'dag.json');
    const secretDag: EstateDagConfig = {
      SchemaVersion: 1,
      DialectEnv: {
        mssql: {
          DB_HOST: 'db.internal',
          DB_PASSWORD: 'super-secret-password',
          API_KEY: 'sk-test-123',
          AUTH_SECRET: 'top-secret',
          ACCESS_TOKEN: 'tok-xyz',
        },
      },
      Layers: DEFAULT_ESTATE_DAG.Layers,
    };
    await writeFile(dagPath, JSON.stringify(secretDag), 'utf8');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: secretDag,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const redacted = RedactPlanSecrets(plan);
    const rawStep = plan.Layers[0].Steps[0];
    const redactedStep = redacted.Layers[0].Steps[0];
    expect(rawStep.Env.DB_PASSWORD).toBe('super-secret-password');
    expect(redactedStep.Env.DB_PASSWORD).toBe('[REDACTED]');
    expect(redactedStep.Env.API_KEY).toBe('[REDACTED]');
    expect(redactedStep.Env.AUTH_SECRET).toBe('[REDACTED]');
    expect(redactedStep.Env.ACCESS_TOKEN).toBe('[REDACTED]');
    expect(redactedStep.Env.DB_HOST).toBe('db.internal');
    expect(redactedStep.Env.DB_PLATFORM).toBe('sqlserver');
    expect(redacted.Levels[0][0].Steps[0].Env.DB_PASSWORD).toBe('[REDACTED]');

    const config = await Config.load();
    const cmd = new TestEstateCertify(['--ref=HEAD', '--dry-run', '--dialects=mssql', `--dag-config=${dagPath}`], config);
    const logged: string[] = [];
    vi.spyOn(cmd, 'log').mockImplementation((msg) => {
      logged.push(String(msg));
    });
    await cmd.run();
    const output = logged.join('\n');
    expect(output).not.toContain('super-secret-password');
    expect(output).not.toContain('sk-test-123');
    expect(output).not.toContain('top-secret');
    expect(output).not.toContain('tok-xyz');
    expect(output).toContain('[REDACTED]');
  });

  it('F-1: discovers runnable BizApp DAG with mj-app.json certification & --layer-overrides, per-repo Cwd/SHAs/change detection, and rejects zero-step layers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-f1-'));
    tempDirs.push(dir);
    const reposRoot = join(dir, 'repos');
    const alphaDir = join(reposRoot, 'mj-bizapps-alpha');
    const betaDir = join(reposRoot, 'mj-bizapps-beta');
    await mkdir(alphaDir, { recursive: true });
    await mkdir(betaDir, { recursive: true });

    const initRepo = (cwd: string, msg: string): string => {
      execFileSync('git', ['init'], { cwd, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@mj.test'], { cwd, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd, stdio: 'ignore' });
      execFileSync('git', ['commit', '--allow-empty', '-m', msg], { cwd, stdio: 'ignore' });
      return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
    };

    // alpha: unchanged since v1.0.0 tag (commit mj-app.json so working tree is clean)
    await writeFile(
      join(alphaDir, 'mj-app.json'),
      JSON.stringify({
        name: 'mj-bizapps-alpha',
        repository: 'https://github.com/MemberJunction/bizapps-alpha',
        certification: {
          suiteNames: ['alpha-it'],
          worldSeedScript: './seed-alpha.mjs',
          lastEdgeTag: 'v1.0.0',
          dbDatabase: 'mj_cert_alpha',
        },
      }),
      'utf8',
    );
    const alphaSha = initRepo(alphaDir, 'alpha base');
    execFileSync('git', ['add', 'mj-app.json'], { cwd: alphaDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add alpha manifest'], { cwd: alphaDir, stdio: 'ignore' });
    execFileSync('git', ['tag', 'v1.0.0'], { cwd: alphaDir, stdio: 'ignore' });
    const alphaHeadSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: alphaDir, encoding: 'utf8' }).trim();
    expect(alphaHeadSha).not.toBe(alphaSha);

    // beta: has new commit since v1.0.0 tag (commit mj-app.json so working tree is clean)
    await writeFile(
      join(betaDir, 'mj-app.json'),
      JSON.stringify({
        name: 'mj-bizapps-beta',
        repository: 'https://github.com/MemberJunction/bizapps-beta',
        dependencies: {
          'mj-bizapps-alpha': { version: '>=1.0.0' },
        },
      }),
      'utf8',
    );
    initRepo(betaDir, 'beta base');
    execFileSync('git', ['add', 'mj-app.json'], { cwd: betaDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add beta manifest'], { cwd: betaDir, stdio: 'ignore' });
    execFileSync('git', ['tag', 'v1.0.0'], { cwd: betaDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '--allow-empty', '-m', 'beta feature'], { cwd: betaDir, stdio: 'ignore' });
    const betaSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: betaDir, encoding: 'utf8' }).trim();
    expect(alphaHeadSha).not.toBe(betaSha);
    const overridesPath = join(dir, 'layer-overrides.json');
    await writeFile(
      overridesPath,
      JSON.stringify({
        'mj-bizapps-beta': {
          SuiteNames: ['beta-it'],
          LastEdgeTag: 'v1.0.0',
          DbDatabase: 'mj_cert_beta',
        },
      }),
      'utf8',
    );
    const loadedOverrides = await LoadEstateLayerOverrides(overridesPath);
    expect(loadedOverrides['mj-bizapps-beta'].SuiteNames).toEqual(['beta-it']);

    // Planner fails closed when a selected layer plans zero executable steps (with --skip-provision)
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: 'mj-root-sha',
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        SkipProvision: true,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
            { AppSlug: 'empty-app', Layer: 1, DependsOn: ['core-mj'] },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/empty-app.*zero verification steps/);

    // Drive the full CLI command with --repos-dir + --layer-overrides
    const seenSteps: Array<{ AppSlug: string; StepId: string; Cwd?: string }> = [];
    const receiptPath = join(dir, 'f1-receipt.json');
    const coreSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    class LiveDiscoveredCmd extends TestEstateCertify {
      protected override createGitRunner(): GitRunner {
        return (args, cwd) => {
          if (cwd) {
            return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
          }
          if (args[0] === 'rev-parse') {
            return coreSha;
          }
          return '';
        };
      }
      protected override createStepRunner(): EstateStepRunner {
        return async (step) => {
          seenSteps.push({ AppSlug: step.AppSlug, StepId: step.StepId, Cwd: step.Cwd });
          return { Status: 'passed', DurationMs: 2 };
        };
      }
    }

    const config = await Config.load();
    const cmd = new LiveDiscoveredCmd(
      [
        '--ref=HEAD',
        '--tier=edge',
        '--dialects=mssql',
        `--repos-dir=${reposRoot}`,
        `--layer-overrides=${overridesPath}`,
        `--receipt-out=${receiptPath}`,
      ],
      config,
    );
    vi.spyOn(cmd, 'log').mockImplementation(() => undefined);
    await cmd.run();

    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(receipt.OverallStatus).toBe('passed');
    const alphaReceipt = receipt.Layers.find((l: { AppSlug: string }) => l.AppSlug === 'mj-bizapps-alpha');
    const betaReceipt = receipt.Layers.find((l: { AppSlug: string }) => l.AppSlug === 'mj-bizapps-beta');
    expect(alphaReceipt.GitSha).toBe(alphaHeadSha);
    expect(alphaReceipt.CleanTree).toBe(true);
    expect(alphaReceipt.ReleaseAction).toBe('skip-release');
    expect(alphaReceipt.TestAction).toBe('run-full-tests');
    expect(alphaReceipt.Status).toBe('passed');
    expect(betaReceipt.GitSha).toBe(betaSha);
    expect(betaReceipt.CleanTree).toBe(true);
    expect(betaReceipt.ReleaseAction).toBe('release');
    expect(betaReceipt.TestAction).toBe('run-full-tests');
    expect(betaReceipt.Status).toBe('passed');
    expect(receipt.UsedLayerOverrides).toBe(true);
    expect(receipt.OverriddenLayers).toEqual(['mj-bizapps-beta']);
    expect(receipt.ProvisioningSkipped).toBe(false);

    const alphaSeed = seenSteps.find((s) => s.StepId === 'mj-bizapps-alpha:mssql:world-seed');
    expect(alphaSeed?.Cwd).toBe(path.resolve(alphaDir));
    const betaIt = seenSteps.find((s) => s.StepId === 'mj-bizapps-beta:mssql:integration-tests');
    expect(betaIt?.Cwd).toBe(FindMonorepoRoot(process.cwd()));

    // Verify CreateDefaultEstateStepRunner passes step.Cwd to the spawned child process
    const cwdCheckScript = join(dir, 'print-cwd.mjs');
    const cwdOutFile = join(dir, 'observed-cwd.txt');
    await writeFile(
      cwdCheckScript,
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(cwdOutFile)}, process.cwd());`,
      'utf8',
    );
    const defaultRunner = CreateDefaultEstateStepRunner({ Cwd: dir });
    const cwdRes = await defaultRunner({
      StepId: 'cwd-check',
      Kind: 'world-seed',
      AppSlug: 'mj-bizapps-alpha',
      NoTeardown: true,
      Command: process.execPath,
      Args: [cwdCheckScript],
      Cwd: alphaDir,
      CommandPreview: `node ${cwdCheckScript}`,
      Env: {},
    });
    expect(cwdRes.Status).toBe('passed');
    const realAlphaDir = execFileSync('node', ['-e', `console.log(require('fs').realpathSync(${JSON.stringify(alphaDir)}))`], {
      encoding: 'utf8',
    }).trim();
    const observedCwd = execFileSync('node', ['-e', `console.log(require('fs').realpathSync(${JSON.stringify((await readFile(cwdOutFile, 'utf8')).trim())}))`], {
      encoding: 'utf8',
    }).trim();
    expect(observedCwd).toBe(realAlphaDir);
  });

  it('F-2: always writes composed upstream manifest to a run-scoped temp file even when ManifestOutPath is omitted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-f2-'));
    tempDirs.push(dir);
    const coreId = '11111111-1111-4111-8111-111111111111';
    const corePath = join(dir, 'core.json');
    await writeFile(corePath, JSON.stringify(makeLayerManifest('core-mj', [], 'world.core.root', coreId)), 'utf8');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          { AppSlug: 'downstream-b', Layer: 1, DependsOn: ['core-mj'], Repo: 'https://github.com/MemberJunction/downstream-b', SuiteNames: ['b-it'] },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    let seenPath: string | undefined;
    let seenMjPath: string | undefined;
    let seenRecords: Record<string, { Id: string }> = {};
    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      // Intentionally omit ManifestOutPath!
      LayerManifestPaths: { 'core-mj': corePath },
      StepRunner: async (step) => {
        if (step.AppSlug === 'downstream-b') {
          seenPath = step.Env.WORLD_MANIFEST_PATH;
          seenMjPath = step.Env.MJ_WORLD_MANIFEST_PATH;
          expect(seenPath).toBeDefined();
          expect(seenMjPath).toBe(seenPath);
          const parsed = JSON.parse(await readFile(seenPath!, 'utf8')) as WorldManifest;
          seenRecords = parsed.Records;
        }
        return { Status: 'passed', DurationMs: 1 };
      },
    });

    expect(receipt.OverallStatus).toBe('passed');
    expect(seenRecords['world.core.root']?.Id).toBe(coreId);
    // Run-scoped temp manifest is cleaned up after execution ends
    expect(seenPath).toBeDefined();
    expect(existsSync(seenPath!)).toBe(false);
  });

  it('F-3: composes upstream plus layer own manifest into per-layer file for both non-UI and ui-regression steps, and picks up world-seed output', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-f3-'));
    tempDirs.push(dir);
    const coreId = '11111111-1111-4111-8111-111111111111';
    const bId = '22222222-2222-4222-8222-222222222222';
    const cId = '33333333-3333-4333-8333-333333333333';

    const corePath = join(dir, 'core.json');
    const bPath = join(dir, 'b.json');
    const cPath = join(dir, 'c-seeded.json'); // created dynamically during c's world-seed step

    await writeFile(corePath, JSON.stringify(makeLayerManifest('core-mj', [], 'world.core', coreId)), 'utf8');
    await writeFile(bPath, JSON.stringify(makeLayerManifest('layer-b', ['core-mj'], 'world.b.own', bId)), 'utf8');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'], WorldManifestPath: corePath },
          {
            AppSlug: 'layer-b',
            Layer: 1,
            DependsOn: ['core-mj'],
            Repo: 'https://github.com/MemberJunction/layer-b',
            SuiteNames: ['b-it'],
            RegressionSuiteName: 'b-reg',
            WorldManifestPath: bPath,
          },
          {
            AppSlug: 'layer-c',
            Layer: 2,
            DependsOn: ['layer-b'],
            Repo: 'https://github.com/MemberJunction/layer-c',
            WorldSeedScript: './seed-c.mjs',
            SuiteNames: ['c-it'],
            WorldManifestPath: cPath,
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    let bItKeys: string[] = [];
    let bUiKeys: string[] = [];
    let cSeedKeys: string[] = [];
    let cItKeys: string[] = [];

    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      StepRunner: async (step) => {
        if (step.StepId === 'layer-b:mssql:integration-tests') {
          const parsed = JSON.parse(await readFile(step.Env.WORLD_MANIFEST_PATH, 'utf8')) as WorldManifest;
          bItKeys = Object.keys(parsed.Records).sort();
        }
        if (step.StepId === 'layer-b:ui-regression') {
          const mountedFile = join(step.Env.WORLD_MANIFEST_DIR, path.posix.basename(step.Env.WORLD_MANIFEST_PATH));
          const parsed = JSON.parse(await readFile(mountedFile, 'utf8')) as WorldManifest;
          bUiKeys = Object.keys(parsed.Records).sort();
        }
        if (step.StepId === 'layer-c:mssql:world-seed') {
          const parsed = JSON.parse(await readFile(step.Env.WORLD_MANIFEST_PATH, 'utf8')) as WorldManifest;
          cSeedKeys = Object.keys(parsed.Records).sort();
          await writeFile(cPath, JSON.stringify(makeLayerManifest('layer-c', ['layer-b'], 'world.c.seeded', cId)), 'utf8');
        }
        if (step.StepId === 'layer-c:mssql:integration-tests') {
          const parsed = JSON.parse(await readFile(step.Env.WORLD_MANIFEST_PATH, 'utf8')) as WorldManifest;
          cItKeys = Object.keys(parsed.Records).sort();
        }
        return { Status: 'passed', DurationMs: 1 };
      },
    });

    expect(receipt.OverallStatus).toBe('passed');
    expect(bItKeys).toEqual(['world.b.own', 'world.core']);
    expect(bUiKeys).toEqual(['world.b.own', 'world.core']);
    expect(cSeedKeys).toEqual(['world.b.own', 'world.core']);
    expect(cItKeys).toEqual(['world.b.own', 'world.c.seeded', 'world.core']);
  });

  it('F-4: enforces strict level barriers when a live layer returns skipped or has zero steps', async () => {
    // Case 1: Level 0 StepRunner returns 'skipped'
    const skipPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      SkipProvision: true,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          { AppSlug: 'downstream-b', Layer: 1, DependsOn: ['core-mj'], SuiteNames: ['b-it'] },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const ranWhenSkipped: string[] = [];
    const skipReceipt = await ExecuteEstateCertPlan(skipPlan, {
      DryRun: false,
      StepRunner: async (step) => {
        ranWhenSkipped.push(step.AppSlug);
        if (step.AppSlug === 'core-mj') {
          return { Status: 'skipped', DurationMs: 1, ErrorMessage: 'prereq skipped' };
        }
        return { Status: 'passed', DurationMs: 1 };
      },
    });
    expect(skipReceipt.OverallStatus).toBe('failed');
    expect(ranWhenSkipped).toEqual(['core-mj']);
    expect(skipReceipt.Layers.find((l) => l.AppSlug === 'downstream-b')?.Status).toBe('skipped');

    // Case 2: Hand-crafted plan with a zero-step layer at Level 0
    const zeroStepPlan = {
      ...skipPlan,
      Layers: [
        { ...skipPlan.Layers[0], Steps: [] },
        skipPlan.Layers[1],
      ],
      Levels: [
        [{ ...skipPlan.Layers[0], Steps: [] }],
        [skipPlan.Layers[1]],
      ],
    };
    const ranWhenZeroStep: string[] = [];
    const zeroReceipt = await ExecuteEstateCertPlan(zeroStepPlan, {
      DryRun: false,
      StepRunner: async (step) => {
        ranWhenZeroStep.push(step.AppSlug);
        return { Status: 'passed', DurationMs: 1 };
      },
    });
    expect(zeroReceipt.OverallStatus).toBe('failed');
    expect(ranWhenZeroStep).toEqual([]);
    expect(zeroReceipt.Layers.find((l) => l.AppSlug === 'core-mj')?.Status).toBe('skipped');
    expect(zeroReceipt.Layers.find((l) => l.AppSlug === 'downstream-b')?.Status).toBe('skipped');
  });

  it('F-5: clears stale ManifestOutPath at live run start and persists partial composed manifest on later failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-f5-'));
    tempDirs.push(dir);
    const coreId = '11111111-1111-4111-8111-111111111111';
    const corePath = join(dir, 'core.json');
    const manifestOutPath = join(dir, 'world-manifest.json');
    await writeFile(corePath, JSON.stringify(makeLayerManifest('core-mj', [], 'world.core', coreId)), 'utf8');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'], WorldManifestPath: corePath },
          { AppSlug: 'downstream-b', Layer: 1, DependsOn: ['core-mj'], Repo: 'https://github.com/MemberJunction/downstream-b', SuiteNames: ['b-it'] },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    // Failure at Level 0: pre-existing STALE file must NOT survive
    await writeFile(manifestOutPath, 'STALE', 'utf8');
    const failL0Receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      ManifestOutPath: manifestOutPath,
      StepRunner: async () => ({ Status: 'failed', DurationMs: 5, ErrorMessage: 'L0 boom' }),
    });
    expect(failL0Receipt.OverallStatus).toBe('failed');
    expect(existsSync(manifestOutPath)).toBe(false);

    // Pass Level 0, fail Level 1: STALE is overwritten with Level 0's valid composed manifest
    await writeFile(manifestOutPath, 'STALE', 'utf8');
    const failL1Receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      ManifestOutPath: manifestOutPath,
      StepRunner: async (step) => {
        if (step.AppSlug === 'downstream-b') {
          return { Status: 'failed', DurationMs: 5, ErrorMessage: 'L1 boom' };
        }
        return { Status: 'passed', DurationMs: 5 };
      },
    });
    expect(failL1Receipt.OverallStatus).toBe('failed');
    expect(existsSync(manifestOutPath)).toBe(true);
    const persisted = JSON.parse(await readFile(manifestOutPath, 'utf8')) as WorldManifest;
    expect(persisted.Records['world.core']?.Id).toBe(coreId);
  });

  it('F-7: serializes ui-regression globally and DB-mutating steps sharing a DB while allowing distinct DBs in parallel', async () => {
    // 1) Shared DB serializes DB-mutating steps AND ui-regression never overlaps
    const sharedDbPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Concurrency: 2,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'app-a', Layer: 1, DependsOn: [], Repo: 'https://github.com/MemberJunction/app-a', SuiteNames: ['a-it'], RegressionSuiteName: 'a-reg' },
          { AppSlug: 'app-b', Layer: 1, DependsOn: [], Repo: 'https://github.com/MemberJunction/app-b', SuiteNames: ['b-it'], RegressionSuiteName: 'b-reg' },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    let dbInFlight = 0;
    let maxDbInFlight = 0;
    let uiInFlight = 0;
    let maxUiInFlight = 0;
    const sharedReceipt = await ExecuteEstateCertPlan(sharedDbPlan, {
      DryRun: false,
      StepRunner: async (step) => {
        if (step.Kind === 'ui-regression') {
          uiInFlight += 1;
          maxUiInFlight = Math.max(maxUiInFlight, uiInFlight);
          await new Promise((r) => setTimeout(r, 25));
          uiInFlight -= 1;
        } else {
          dbInFlight += 1;
          maxDbInFlight = Math.max(maxDbInFlight, dbInFlight);
          await new Promise((r) => setTimeout(r, 25));
          dbInFlight -= 1;
        }
        return { Status: 'passed', DurationMs: 25 };
      },
    });
    expect(sharedReceipt.OverallStatus).toBe('passed');
    expect(maxDbInFlight).toBe(1);
    expect(maxUiInFlight).toBe(1);

    // 2) Distinct DbDatabase allows DB-mutating steps in parallel while ui-regression still serializes
    const isolatedDbPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Concurrency: 2,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'app-a', Layer: 1, DependsOn: [], Repo: 'https://github.com/MemberJunction/app-a', SuiteNames: ['a-it'], RegressionSuiteName: 'a-reg', DbDatabase: 'mj_a' },
          { AppSlug: 'app-b', Layer: 1, DependsOn: [], Repo: 'https://github.com/MemberJunction/app-b', SuiteNames: ['b-it'], RegressionSuiteName: 'b-reg', DbDatabase: 'mj_b' },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    let isoDbInFlight = 0;
    let isoMaxDbInFlight = 0;
    let isoUiInFlight = 0;
    let isoMaxUiInFlight = 0;
    let isoInstallInFlight = 0;
    let isoMaxInstallInFlight = 0;
    const dbArrived = new Set<string>();
    let releaseDbBarrier!: () => void;
    const dbBarrier = new Promise<void>((r) => {
      releaseDbBarrier = r;
    });
    const isoReceipt = await ExecuteEstateCertPlan(isolatedDbPlan, {
      DryRun: false,
      StepRunner: async (step) => {
        if (step.Kind === 'ui-regression') {
          isoUiInFlight += 1;
          isoMaxUiInFlight = Math.max(isoMaxUiInFlight, isoUiInFlight);
          await new Promise((r) => setTimeout(r, 25));
          isoUiInFlight -= 1;
        } else if (step.Kind === 'app-install') {
          // app-install MUST serialize on the host-root mutex even across distinct DBs (C3 F-7)
          isoInstallInFlight += 1;
          isoMaxInstallInFlight = Math.max(isoMaxInstallInFlight, isoInstallInFlight);
          await new Promise((r) => setTimeout(r, 25));
          isoInstallInFlight -= 1;
        } else if (step.Kind === 'integration-tests') {
          isoDbInFlight += 1;
          isoMaxDbInFlight = Math.max(isoMaxDbInFlight, isoDbInFlight);
          dbArrived.add(step.AppSlug);
          if (dbArrived.size === 2) {
            releaseDbBarrier();
          }
          await Promise.race([
            dbBarrier,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('Isolated DB steps did not run concurrently!')), 2_000),
            ),
          ]);
          isoDbInFlight -= 1;
        }
        return { Status: 'passed', DurationMs: 25 };
      },
    });
    expect(isoReceipt.OverallStatus).toBe('passed');
    expect(isoMaxInstallInFlight).toBe(1);
    expect(isoMaxDbInFlight).toBe(2);
    expect(isoMaxUiInFlight).toBe(1);
  });

  it('C3 F-1: sets per-step Cwd by kind (ui-regression inside monorepo, integration/benchmark require mj.config.cjs, world-seed keeps RepoDir)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c3-f1-'));
    tempDirs.push(dir);
    const repoWithConfig = join(dir, 'with-config');
    const repoWithoutConfig = join(dir, 'without-config');
    await mkdir(repoWithConfig, { recursive: true });
    await mkdir(repoWithoutConfig, { recursive: true });
    await writeFile(join(repoWithConfig, 'mj.config.cjs'), 'module.exports = {};\n', 'utf8');

    const expectedHostRoot = FindMonorepoRoot(process.cwd())!;
    expect(IsInsideMonorepo(expectedHostRoot)).toBe(true);

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: true,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'configured-app',
            Layer: 0,
            DependsOn: [],
            Repo: 'https://github.com/MemberJunction/configured-app',
            RepoDir: repoWithConfig,
            WorldSeedScript: './seed.mjs',
            SuiteNames: ['cfg-it'],
            BenchmarkSuiteName: 'cfg-bench',
            RegressionSuiteName: 'cfg-ui',
          },
          {
            AppSlug: 'external-app',
            Layer: 1,
            DependsOn: ['configured-app'],
            Repo: 'https://github.com/MemberJunction/external-app',
            RepoDir: repoWithoutConfig,
            WorldSeedScript: './seed.mjs',
            SuiteNames: ['ext-it'],
            BenchmarkSuiteName: 'ext-bench',
            RegressionSuiteName: 'ext-ui',
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const configured = plan.Layers.find((l) => l.AppSlug === 'configured-app')!;
    expect(configured.Steps.find((s) => s.Kind === 'world-seed')?.Cwd).toBe(repoWithConfig);
    expect(configured.Steps.find((s) => s.Kind === 'integration-tests')?.Cwd).toBe(repoWithConfig);
    expect(configured.Steps.find((s) => s.Kind === 'benchmark')?.Cwd).toBe(repoWithConfig);
    const cfgUiCwd = configured.Steps.find((s) => s.Kind === 'ui-regression')?.Cwd;
    expect(cfgUiCwd).toBe(expectedHostRoot);
    expect(IsInsideMonorepo(cfgUiCwd)).toBe(true);

    const external = plan.Layers.find((l) => l.AppSlug === 'external-app')!;
    expect(external.Steps.find((s) => s.Kind === 'world-seed')?.Cwd).toBe(repoWithoutConfig);
    expect(external.Steps.find((s) => s.Kind === 'integration-tests')?.Cwd).toBe(expectedHostRoot);
    expect(external.Steps.find((s) => s.Kind === 'benchmark')?.Cwd).toBe(expectedHostRoot);
    const extUiCwd = external.Steps.find((s) => s.Kind === 'ui-regression')?.Cwd;
    expect(extUiCwd).toBe(expectedHostRoot);
    expect(IsInsideMonorepo(extUiCwd)).toBe(true);
  });

  it('C3 F-8: strictly validates --layer-overrides entries, rejects unknown keys/slugs, and resolves relative paths against layer RepoDir', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c3-f8-'));
    tempDirs.push(dir);
    const writeJson = async (name: string, payload: unknown): Promise<string> => {
      const p = join(dir, name);
      await writeFile(p, JSON.stringify(payload), 'utf8');
      return p;
    };

    const nonArraySuites = await writeJson('bad-suites.json', { 'core-mj': { SuiteNames: 'not-an-array' } });
    await expect(LoadEstateLayerOverrides(nonArraySuites)).rejects.toThrow(/SuiteNames.*array of non-empty strings/);

    const unknownKey = await writeJson('unknown-key.json', { 'core-mj': { BogusField: true } });
    await expect(LoadEstateLayerOverrides(unknownKey)).rejects.toThrow(/unknown key 'BogusField'/);

    const badBool = await writeJson('bad-bool.json', { 'core-mj': { HasNewCommitsSincePriorEdge: 'yes' } });
    await expect(LoadEstateLayerOverrides(badBool)).rejects.toThrow(/HasNewCommitsSincePriorEdge.*boolean/);

    const badTimeout = await writeJson('bad-timeout.json', { 'core-mj': { StepTimeoutMs: -5 } });
    await expect(LoadEstateLayerOverrides(badTimeout)).rejects.toThrow(/StepTimeoutMs.*positive number/);

    const emptySlug = await writeJson('empty-slug.json', { '   ': { SuiteNames: ['s'] } });
    await expect(LoadEstateLayerOverrides(emptySlug)).rejects.toThrow(/AppSlug key must be a non-empty string/);

    // Reject unknown AppSlug in both BuildOpenAppDagFromManifests and ApplyEstateLayerOverrides
    expect(() =>
      BuildOpenAppDagFromManifests(
        [{ AppSlug: 'app-a', Dependencies: [], RepoDir: join(dir, 'app-a') }],
        { LayerOverrides: { 'ghost-app': { SuiteNames: ['x'] } } },
      ),
    ).toThrow(/Unknown AppSlug 'ghost-app'/);

    expect(() =>
      ApplyEstateLayerOverrides(
        { SchemaVersion: 1, Layers: [{ AppSlug: 'core-mj', Layer: 0, DependsOn: [] }] },
        { 'not-in-dag': { SuiteNames: ['x'] } },
      ),
    ).toThrow(/Unknown AppSlug 'not-in-dag'/);

    // Resolve relative RepoDir, WorldSeedScript, and WorldManifestPath against the layer's RepoDir
    const baseRepoDir = join(dir, 'repos', 'app-a');
    const relOverridesPath = await writeJson('relative-paths.json', {
      'app-a': {
        RepoDir: './packages/host',
        WorldSeedScript: './scripts/seed.mjs',
        WorldManifestPath: './manifests/world-manifest.json',
        SuiteNames: ['app-a-it'],
      },
    });
    const parsedOverrides = await LoadEstateLayerOverrides(relOverridesPath);
    const dag = BuildOpenAppDagFromManifests(
      [{ AppSlug: 'app-a', Dependencies: [], RepoDir: baseRepoDir }],
      { LayerOverrides: parsedOverrides },
    );
    const layer = dag.Layers.find((l) => l.AppSlug === 'app-a')!;
    const expectedRepoDir = path.resolve(baseRepoDir, 'packages/host');
    expect(layer.RepoDir).toBe(expectedRepoDir);
    expect(layer.WorldSeedScript).toBe(path.resolve(expectedRepoDir, 'scripts/seed.mjs'));
    expect(layer.WorldManifestPath).toBe(path.resolve(expectedRepoDir, 'manifests/world-manifest.json'));
  });

  it('C3 F-9: computes DB lock keys from merged BaseEnv + step.Env and treats unknown DB as conflicting on same platform', async () => {
    // 1) Two layers omitting DbDatabase inherit the same BaseEnv.DB_DATABASE and must serialize
    const inheritedPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Concurrency: 2,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'app-a', Layer: 1, DependsOn: [], Repo: 'https://github.com/MemberJunction/app-a', SuiteNames: ['a-it'] },
          { AppSlug: 'app-b', Layer: 1, DependsOn: [], Repo: 'https://github.com/MemberJunction/app-b', SuiteNames: ['b-it'] },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    let inheritedInFlight = 0;
    let inheritedMaxInFlight = 0;
    const inheritedReceipt = await ExecuteEstateCertPlan(inheritedPlan, {
      DryRun: false,
      BaseEnv: { DB_DATABASE: 'mj_shared_from_env', DB_HOST: 'db.local', DB_PORT: '1433' },
      StepRunner: async () => {
        inheritedInFlight += 1;
        inheritedMaxInFlight = Math.max(inheritedMaxInFlight, inheritedInFlight);
        await new Promise((r) => setTimeout(r, 25));
        inheritedInFlight -= 1;
        return { Status: 'passed', DurationMs: 25 };
      },
    });
    expect(inheritedReceipt.OverallStatus).toBe('passed');
    expect(inheritedMaxInFlight).toBe(1);

    // 2) Unknown DB on app-a MUST serialize with known DB 'mj_known' on app-b (same platform)
    const unknownVsKnownPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Concurrency: 2,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'app-a', Layer: 1, DependsOn: [], Repo: 'https://github.com/MemberJunction/app-a', SuiteNames: ['a-it'] },
          { AppSlug: 'app-b', Layer: 1, DependsOn: [], Repo: 'https://github.com/MemberJunction/app-b', SuiteNames: ['b-it'], DbDatabase: 'mj_known' },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    let mixedInFlight = 0;
    let mixedMaxInFlight = 0;
    const mixedReceipt = await ExecuteEstateCertPlan(unknownVsKnownPlan, {
      DryRun: false,
      BaseEnv: {},
      StepRunner: async () => {
        mixedInFlight += 1;
        mixedMaxInFlight = Math.max(mixedMaxInFlight, mixedInFlight);
        await new Promise((r) => setTimeout(r, 25));
        mixedInFlight -= 1;
        return { Status: 'passed', DurationMs: 25 };
      },
    });
    expect(mixedReceipt.OverallStatus).toBe('passed');
    expect(mixedMaxInFlight).toBe(1);
  });

  it('C3 F-10: refuses to delete or overwrite ManifestOutPath when it matches any input manifest (direct or symlink)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c3-f10-'));
    tempDirs.push(dir);
    const inputManifestPath = join(dir, 'world-manifest.json');
    const symlinkPath = join(dir, 'world-manifest-link.json');
    const content = JSON.stringify(makeLayerManifest('core-mj', [], 'world.core', '11111111-1111-4111-8111-111111111111'));
    await writeFile(inputManifestPath, content, 'utf8');
    await symlink(inputManifestPath, symlinkPath);

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'], WorldManifestPath: inputManifestPath },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    for (const outPath of [inputManifestPath, symlinkPath]) {
      const executed: string[] = [];
      const receipt = await ExecuteEstateCertPlan(plan, {
        DryRun: false,
        ManifestOutPath: outPath,
        StepRunner: async (step) => {
          executed.push(step.StepId);
          return { Status: 'passed', DurationMs: 1 };
        },
      });
      expect(receipt.OverallStatus).toBe('failed');
      expect(receipt.ManifestError).toMatch(/Refusing to delete or overwrite an input manifest/);
      expect(executed).toEqual([]);
      expect(existsSync(inputManifestPath)).toBe(true);
      expect(await readFile(inputManifestPath, 'utf8')).toBe(content);
    }
  });

  it('C3 F-13: copies manifest into an isolated per-layer temp dir for Docker /app/world-manifest mount (never repo checkout or .env)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c3-f13-'));
    tempDirs.push(dir);
    const repoDir = join(dir, 'repo-with-secrets');
    await mkdir(repoDir, { recursive: true });
    await writeFile(join(repoDir, '.env'), 'DB_PASSWORD=top-secret\n', 'utf8');
    const coreManifestPath = join(repoDir, 'core-manifest.json');
    const manifestOutPath = join(repoDir, 'out-manifest.json');
    await writeFile(
      coreManifestPath,
      JSON.stringify(makeLayerManifest('core-mj', [], 'world.core', '11111111-1111-4111-8111-111111111111')),
      'utf8',
    );

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'core-mj',
            Layer: 0,
            DependsOn: [],
            SuiteNames: ['core-it'],
            RegressionSuiteName: 'core-ui',
            WorldManifestPath: coreManifestPath,
          },
          {
            AppSlug: 'downstream-no-own-manifest',
            Layer: 1,
            DependsOn: ['core-mj'],
            Repo: 'https://github.com/MemberJunction/downstream-no-own-manifest',
            SuiteWaiverReason: 'UI-only downstream layer verifying isolated manifest mount',
            RegressionSuiteName: 'downstream-ui',
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const mountedDirs: Array<{ Slug: string; Dir: string; Entries: string[]; ContainerPath: string }> = [];
    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      ManifestOutPath: manifestOutPath,
      StepRunner: async (step) => {
        if (step.Kind === 'ui-regression') {
          const mountDir = step.Env.WORLD_MANIFEST_DIR;
          expect(mountDir).toBeDefined();
          expect(path.resolve(mountDir)).not.toBe(path.resolve(repoDir));
          const entries = await readdir(mountDir);
          mountedDirs.push({
            Slug: step.AppSlug,
            Dir: mountDir,
            Entries: entries,
            ContainerPath: step.Env.WORLD_MANIFEST_PATH,
          });
        }
        return { Status: 'passed', DurationMs: 1 };
      },
    });

    expect(receipt.OverallStatus).toBe('passed');
    expect(mountedDirs).toHaveLength(2);
    for (const mount of mountedDirs) {
      expect(mount.Entries).toEqual(['world-manifest.json']);
      expect(mount.Entries).not.toContain('.env');
      expect(mount.ContainerPath).toBe('/app/world-manifest/world-manifest.json');
      // Temp mount dir is cleaned up after execution
      expect(existsSync(mount.Dir)).toBe(false);
    }
    expect(mountedDirs[0].Dir).not.toBe(mountedDirs[1].Dir);
  });

  it('P0 #1: emits canonical per-layer, per-dialect provisioning order with rls-reconcile after sync-push/app-install, isolated DB env, and explicit --skip-provision flag', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-p0-1-'));
    tempDirs.push(dir);
    const ordersMigrationsDir = join(dir, 'migrations');
    const ordersMigrationsPgDir = join(dir, 'migrations-pg');
    await mkdir(ordersMigrationsDir, { recursive: true });
    await mkdir(ordersMigrationsPgDir, { recursive: true });

    expect(Object.keys(TestEstateCertify.flags)).toEqual(
      expect.arrayContaining(['skip-provision', 'isolate-dbs']),
    );
    expect(DeriveLayerDbDatabase('mj-bizapps-orders')).toBe('mj_cert_mj_bizapps_orders');
    expect(DeriveLayerDbDatabase('mj-bizapps-orders', 'MJ_Base')).toBe('mj_base_mj_bizapps_orders');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql', 'postgres'],
      BenchEnabled: true,
      IsolateLayerDatabases: true,
      Dag: {
        SchemaVersion: 1,
        DialectEnv: {
          postgres: { DB_DATABASE: 'pg_base', PG_DATABASE: 'pg_base' },
        },
        Layers: [
          {
            AppSlug: 'core-mj',
            Layer: 0,
            DependsOn: [],
            MetadataDir: 'metadata',
            TestMetadataDirs: ['tests/metadata'],
            WorldSeedScript: './seed-core.mjs',
            SuiteNames: ['core-it'],
            BenchmarkSuiteName: 'core-bench',
            RegressionSuiteName: 'core-ui',
          },
          {
            AppSlug: 'bizapps-orders',
            Layer: 1,
            DependsOn: ['core-mj'],
            DbDatabase: 'custom_orders_db',
            MigrationsDir: ordersMigrationsDir,
            MetadataDir: 'metadata',
            TestMetadataDirs: ['metadata-test-a', 'metadata-test-b'],
            AppInstallSource: './repos/bizapps-orders',
            WorldSeedScript: './seed-orders.mjs',
            SuiteNames: ['orders-it'],
            BenchmarkSuiteName: 'orders-bench',
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const coreMssqlKinds = plan.Layers[0].Steps.filter((s) => s.Dialect === 'mssql').map((s) => s.Kind);
    expect(coreMssqlKinds).toEqual([
      'migrate',
      'sync-push',
      'sync-push',
      'codegen',
      'rls-reconcile',
      'world-seed',
      'integration-tests',
      'benchmark',
    ]);
    // core-mj must NOT emit app-install
    expect(plan.Layers[0].Steps.some((s) => s.Kind === 'app-install')).toBe(false);
    // core-mj derives isolated DB_DATABASE / PG_DATABASE per dialect
    const corePgMigrate = plan.Layers[0].Steps.find((s) => s.Dialect === 'postgres' && s.Kind === 'migrate')!;
    expect(corePgMigrate.Env.DB_DATABASE).toBe('pg_base_core_mj');
    expect(corePgMigrate.Env.PG_DATABASE).toBe('pg_base_core_mj');
    const coreCodegen = plan.Layers[0].Steps.find((s) => s.Dialect === 'mssql' && s.Kind === 'codegen')!;
    expect(coreCodegen.Args).toEqual(['codegen', '--skipfiles', '--skip-commands', '--no-ai']);
    const coreTestSync = plan.Layers[0].Steps.find((s) => s.StepId === 'core-mj:mssql:sync-push-test-1')!;
    expect(coreTestSync.Args).toEqual(['sync', 'push', '--dir', 'tests/metadata', '--ci']);

    // OpenApp layer on isolated DB replays core bootstrap (migrate, sync-push x2, codegen) into custom_orders_db FIRST,
    // then emits its own provisioning (migrate -> sync-push x3 -> codegen -> app-install -> rls-reconcile) and tests
    const ordersPgSteps = plan.Layers[1].Steps.filter((s) => s.Dialect === 'postgres');
    expect(ordersPgSteps.map((s) => s.Kind)).toEqual([
      'migrate',
      'sync-push',
      'sync-push',
      'codegen',
      'migrate',
      'sync-push',
      'sync-push',
      'sync-push',
      'codegen',
      'app-install',
      'rls-reconcile',
      'world-seed',
      'integration-tests',
      'benchmark',
    ]);
    const ordersBootstrapMigrate = ordersPgSteps[0];
    expect(ordersBootstrapMigrate.StepId).toBe('bizapps-orders:bootstrap-core-mj:postgres:migrate');
    expect(ordersBootstrapMigrate.Env.DB_DATABASE).toBe('custom_orders_db');
    expect(ordersBootstrapMigrate.Env.PG_DATABASE).toBe('custom_orders_db');
    const ordersMigrate = ordersPgSteps[4];
    expect(ordersMigrate.Args).toEqual(['migrate', '--dir', ordersMigrationsPgDir]);
    expect(ordersMigrate.Env.DB_DATABASE).toBe('custom_orders_db');
    expect(ordersMigrate.Env.PG_DATABASE).toBe('custom_orders_db');
    const ordersAppInstall = ordersPgSteps.find((s) => s.Kind === 'app-install')!;
    expect(ordersAppInstall.Args).toEqual(['app', 'install', './repos/bizapps-orders', '--non-interactive']);
    const ordersRls = ordersPgSteps.find((s) => s.Kind === 'rls-reconcile')!;
    expect(ordersRls.Args).toEqual(['rls', 'reconcile']);

    const syncIdx = ordersPgSteps.findIndex((s) => s.StepId === 'bizapps-orders:postgres:sync-push');
    const appInstallIdx = ordersPgSteps.findIndex((s) => s.StepId === 'bizapps-orders:postgres:app-install');
    const rlsIdx = ordersPgSteps.findIndex((s) => s.StepId === 'bizapps-orders:postgres:rls-reconcile');
    expect(rlsIdx).toBeGreaterThan(syncIdx);
    expect(rlsIdx).toBeGreaterThan(appInstallIdx);

    // Receipt records StepId, Kind, Dialect, Status, DurationMs, optional Error, and ProvisioningSkipped
    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      StepRunner: async (step) =>
        step.StepId === 'core-mj:mssql:rls-reconcile'
          ? { Status: 'failed', DurationMs: 17, ErrorMessage: 'RLS policy compile error' }
          : { Status: 'passed', DurationMs: 5 },
    });
    expect(receipt.OverallStatus).toBe('failed');
    expect(receipt.ProvisioningSkipped).toBe(false);
    const rlsResult = receipt.Layers[0].StepResults.find((s) => s.StepId === 'core-mj:mssql:rls-reconcile')!;
    expect(rlsResult).toMatchObject({
      StepId: 'core-mj:mssql:rls-reconcile',
      Kind: 'rls-reconcile',
      Dialect: 'mssql',
      Status: 'failed',
      DurationMs: 17,
      Error: 'RLS policy compile error',
    });

    // --skip-provision omits provisioning stages AND explicitly marks ProvisioningSkipped: true
    const skippedPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      SkipProvision: true,
      Dag: DEFAULT_ESTATE_DAG,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    expect(skippedPlan.Layers[0].Steps.map((s) => s.Kind)).toEqual(['integration-tests', 'ui-regression']);
    const skippedReceipt = await ExecuteEstateCertPlan(skippedPlan, {
      DryRun: false,
      StepRunner: async () => ({ Status: 'passed', DurationMs: 1 }),
    });
    expect(skippedReceipt.OverallStatus).toBe('passed');
    expect(skippedReceipt.ProvisioningSkipped).toBe(true);
  });

  it('P0 #2: follows directory symlinks, records broken symlinks/skipped dirs, and fails closed on zero discovered manifests', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-p0-2-'));
    tempDirs.push(dir);
    const realAppDir = join(dir, 'external', 'mj-bizapps-symlinked');
    await mkdir(realAppDir, { recursive: true });
    await writeFile(
      join(realAppDir, 'mj-app.json'),
      JSON.stringify({ name: 'mj-bizapps-symlinked' }),
      'utf8',
    );
    const regularFile = join(dir, 'external', 'not-a-dir.txt');
    await writeFile(regularFile, 'hello', 'utf8');

    const reposDir = join(dir, 'repos');
    await mkdir(reposDir, { recursive: true });
    await mkdir(join(reposDir, 'no-manifest-dir'), { recursive: true });
    await symlink(realAppDir, join(reposDir, 'mj-bizapps-symlinked'));
    await symlink(join(dir, 'does-not-exist'), join(reposDir, 'broken-link'));
    await symlink(regularFile, join(reposDir, 'file-link'));

    const warnings: string[] = [];
    const dag = await DiscoverOpenAppDagFromRepos({
      ReposDir: reposDir,
      OnWarning: (msg) => warnings.push(msg),
    });
    expect(dag.Layers.map((l) => l.AppSlug)).toEqual(['core-mj', 'mj-bizapps-symlinked']);
    expect(warnings.some((w) => w.includes('broken-link'))).toBe(true);
    expect(dag.SkippedDirectories).toEqual(
      expect.arrayContaining([
        expect.stringContaining('broken-link'),
        expect.stringContaining('file-link'),
        expect.stringContaining('no-manifest-dir'),
      ]),
    );

    // Zero discovered manifests MUST fail closed (never emit core-mj-only DAG)
    const emptyReposDir = join(dir, 'empty-repos');
    await mkdir(join(emptyReposDir, 'plain-dir'), { recursive: true });
    await symlink(join(dir, 'missing-target'), join(emptyReposDir, 'dangling'));
    await expect(
      DiscoverOpenAppDagFromRepos({ ReposDir: emptyReposDir, OnWarning: () => undefined }),
    ).rejects.toThrow(/No 'mj-app\.json' manifests discovered.*dangling.*plain-dir/);
  });

  it('P0 #3: enforces clean working tree (including untracked files) and exact 40-hex HEAD SHA per selected layer', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-p0-3-'));
    tempDirs.push(dir);
    const layerRepo = join(dir, 'mj-bizapps-orders');
    await mkdir(layerRepo, { recursive: true });
    execFileSync('git', ['init'], { cwd: layerRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@mj.test'], { cwd: layerRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: layerRepo, stdio: 'ignore' });
    await writeFile(
      join(layerRepo, 'mj-app.json'),
      JSON.stringify({ name: 'mj-bizapps-orders', certification: { suiteNames: ['orders-it'] } }),
      'utf8',
    );
    execFileSync('git', ['add', 'mj-app.json'], { cwd: layerRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init orders'], { cwd: layerRepo, stdio: 'ignore' });
    const realHeadSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: layerRepo, encoding: 'utf8' }).trim();
    expect(FULL_GIT_SHA_PATTERN.test(realHeadSha)).toBe(true);

    // 1) Explicit CurrentSha mismatch fails naming the offending layer
    const dagConfigMismatch = join(dir, 'dag-mismatch.json');
    await writeFile(
      dagConfigMismatch,
      JSON.stringify({
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          {
            AppSlug: 'bizapps-orders',
            Layer: 1,
            DependsOn: ['core-mj'],
            RepoDir: layerRepo,
            CurrentSha: TEST_SHA_C,
            SuiteNames: ['orders-it'],
          },
        ],
      }),
      'utf8',
    );

    const makeHostCleanGit = (): GitRunner => (args, cwd) => {
      if (cwd) {
        return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
      }
      if (args[0] === 'rev-parse') {
        return TEST_SHA_A;
      }
      return '';
    };

    const config = await Config.load();
    class MockHostCmd extends TestEstateCertify {
      protected override createGitRunner(): GitRunner {
        return makeHostCleanGit();
      }
      protected override createStepRunner(): EstateStepRunner {
        return async () => ({ Status: 'passed', DurationMs: 1 });
      }
    }

    const mismatchReceiptPath = join(dir, 'mismatch-receipt.json');
    const mismatchCmd = new MockHostCmd(
      ['--ref=HEAD', `--dag-config=${dagConfigMismatch}`, `--receipt-out=${mismatchReceiptPath}`],
      config,
    );
    vi.spyOn(mismatchCmd, 'log').mockImplementation(() => undefined);
    vi.spyOn(mismatchCmd, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT_${code}`);
    }) as never);
    await expect(mismatchCmd.run()).rejects.toThrow('EXIT_1');
    const mismatchReceipt = JSON.parse(await readFile(mismatchReceiptPath, 'utf8'));
    expect(mismatchReceipt.OverallStatus).toBe('failed');
    expect(mismatchReceipt.VerificationError).toContain('bizapps-orders');
    expect(mismatchReceipt.VerificationError).toContain(TEST_SHA_C);
    expect(mismatchReceipt.VerificationError).toContain(realHeadSha);

    // 2) Untracked test file inside layer RepoDir fails closed and records CleanTree: false
    await writeFile(join(layerRepo, 'untracked.test.ts'), 'export {};\n', 'utf8');
    const dirtyDagConfig = join(dir, 'dag-dirty.json');
    await writeFile(
      dirtyDagConfig,
      JSON.stringify({
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          {
            AppSlug: 'bizapps-orders',
            Layer: 1,
            DependsOn: ['core-mj'],
            RepoDir: layerRepo,
            SuiteNames: ['orders-it'],
          },
        ],
      }),
      'utf8',
    );
    const dirtyReceiptPath = join(dir, 'dirty-receipt.json');
    const dirtyCmd = new MockHostCmd(
      ['--ref=HEAD', `--dag-config=${dirtyDagConfig}`, `--receipt-out=${dirtyReceiptPath}`],
      config,
    );
    vi.spyOn(dirtyCmd, 'log').mockImplementation(() => undefined);
    vi.spyOn(dirtyCmd, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT_${code}`);
    }) as never);
    await expect(dirtyCmd.run()).rejects.toThrow('EXIT_1');
    const dirtyReceipt = JSON.parse(await readFile(dirtyReceiptPath, 'utf8'));
    expect(dirtyReceipt.OverallStatus).toBe('failed');
    expect(dirtyReceipt.VerificationError).toContain('bizapps-orders');
    expect(dirtyReceipt.VerificationError).toContain('untracked.test.ts');
    const offendingLayer = dirtyReceipt.Layers.find((l: { AppSlug: string }) => l.AppSlug === 'bizapps-orders');
    expect(offendingLayer.CleanTree).toBe(false);
    expect(offendingLayer.GitSha).toBe(realHeadSha);

    // 3) Direct VerifyLayerRepositories rejects non-40-hex explicit CurrentSha
    const shortShaResult = VerifyLayerRepositories(
      {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'bizapps-orders', Layer: 0, DependsOn: [], RepoDir: layerRepo, CurrentSha: 'abc1234' },
        ],
      },
      undefined,
      TEST_SHA_A,
      true,
      false,
      makeHostCleanGit(),
    );
    expect(shortShaResult.ErrorMessage).toContain('bizapps-orders');
    expect(shortShaResult.ErrorMessage).toContain('40-hex');
  });

  it('P0 #4b & F-2: rejects manifest AppSlug mismatch, non-40-hex GitSha, and GitSha mismatch, and exits 1 when dry-run receipt fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-p0-4b-'));
    tempDirs.push(dir);
    const id = '44444444-4444-4444-8444-444444444444';

    const makeCasePlan = (manifestPath: string) =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        SkipProvision: true,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'], WorldManifestPath: manifestPath },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      });

    // 1) AppSlug mismatch
    const wrongSlugPath = join(dir, 'wrong-slug.json');
    await writeFile(wrongSlugPath, JSON.stringify(makeLayerManifest('other-app', [], 'world.core', id, TEST_SHA_A)), 'utf8');
    const wrongSlugReceipt = await ExecuteEstateCertPlan(makeCasePlan(wrongSlugPath), {
      DryRun: false,
      StepRunner: async () => ({ Status: 'passed', DurationMs: 1 }),
    });
    expect(wrongSlugReceipt.OverallStatus).toBe('failed');
    expect(wrongSlugReceipt.ManifestError).toMatch(/mismatched Layer\.AppSlug 'other-app'.*expected 'core-mj'/);

    // 2) Short/invalid GitSha
    const shortShaPath = join(dir, 'short-sha.json');
    await writeFile(shortShaPath, JSON.stringify(makeLayerManifest('core-mj', [], 'world.core', id, 'abc1234')), 'utf8');
    const shortShaReceipt = await ExecuteEstateCertPlan(makeCasePlan(shortShaPath), {
      DryRun: false,
      StepRunner: async () => ({ Status: 'passed', DurationMs: 1 }),
    });
    expect(shortShaReceipt.OverallStatus).toBe('failed');
    expect(shortShaReceipt.ManifestError).toMatch(/Layer\.GitSha must be a 40-character hexadecimal/);

    // 3) Valid 40-hex GitSha mismatch
    const wrongShaPath = join(dir, 'wrong-sha.json');
    await writeFile(wrongShaPath, JSON.stringify(makeLayerManifest('core-mj', [], 'world.core', id, TEST_SHA_B)), 'utf8');
    const wrongShaReceipt = await ExecuteEstateCertPlan(makeCasePlan(wrongShaPath), {
      DryRun: false,
      StepRunner: async () => ({ Status: 'passed', DurationMs: 1 }),
    });
    expect(wrongShaReceipt.OverallStatus).toBe('failed');
    expect(wrongShaReceipt.ManifestError).toMatch(new RegExp(`mismatched Layer\\.GitSha '${TEST_SHA_B}'.*expected '${TEST_SHA_A}'`));

    // 4) Dynamic world-seed manifest with mismatched GitSha fails the layer loudly immediately after world-seed
    const seedOutPath = join(dir, 'seed-out.json');
    const seedPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      SkipProvision: true,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'core-mj',
            Layer: 0,
            DependsOn: [],
            SuiteNames: ['core-it'],
            WorldSeedScript: './seed.mjs',
            WorldManifestPath: seedOutPath,
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const seedReceipt = await ExecuteEstateCertPlan(seedPlan, {
      DryRun: false,
      StepRunner: async () => {
        await writeFile(seedOutPath, JSON.stringify(makeLayerManifest('core-mj', [], 'world.seed', id, TEST_SHA_B)), 'utf8');
        return { Status: 'passed', DurationMs: 2 };
      },
    });
    expect(seedReceipt.OverallStatus).toBe('failed');
    expect(seedReceipt.Layers[0].Status).toBe('failed');
    expect(seedReceipt.ManifestError).toMatch(/mismatched Layer\.GitSha/);

    // 5) F-2: Dry-run CLI with failed manifest verification exits 1
    const dryDagPath = join(dir, 'dry-dag.json');
    const dryManifestOut = join(dir, 'dry-out.json');
    const dryReceiptOut = join(dir, 'dry-receipt.json');
    await writeFile(
      dryDagPath,
      JSON.stringify({
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'], WorldManifestPath: wrongSlugPath },
        ],
      }),
      'utf8',
    );
    const config = await Config.load();
    class DryGitCmd extends TestEstateCertify {
      protected override createGitRunner(): GitRunner {
        return (args) => (args[0] === 'rev-parse' ? TEST_SHA_A : '');
      }
    }
    const dryCmd = new DryGitCmd(
      [
        '--ref=HEAD',
        '--dry-run',
        `--dag-config=${dryDagPath}`,
        `--manifest-out=${dryManifestOut}`,
        `--receipt-out=${dryReceiptOut}`,
      ],
      config,
    );
    vi.spyOn(dryCmd, 'log').mockImplementation(() => undefined);
    vi.spyOn(dryCmd, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT_${code}`);
    }) as never);
    await expect(dryCmd.run()).rejects.toThrow('EXIT_1');
    const dryReceipt = JSON.parse(await readFile(dryReceiptOut, 'utf8'));
    expect(dryReceipt.OverallStatus).toBe('failed');
  });

  it('P0 #5b: flags --layer-overrides escape hatch inside release-cert-receipt.json on both normal and failed-verification runs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-p0-5b-'));
    tempDirs.push(dir);
    const overridesPath = join(dir, 'overrides.json');
    await writeFile(
      overridesPath,
      JSON.stringify({
        'core-mj': { SuiteNames: ['custom-core-it'] },
      }),
      'utf8',
    );
    const receiptPath = join(dir, 'overrides-receipt.json');
    const config = await Config.load();
    class CleanGitCmd extends TestEstateCertify {
      protected override createGitRunner(): GitRunner {
        return (args) => (args[0] === 'rev-parse' ? TEST_SHA_A : '');
      }
    }
    const cmd = new CleanGitCmd(
      ['--ref=HEAD', '--dry-run', `--layer-overrides=${overridesPath}`, `--receipt-out=${receiptPath}`],
      config,
    );
    vi.spyOn(cmd, 'log').mockImplementation(() => undefined);
    await cmd.run();
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(receipt.UsedLayerOverrides).toBe(true);
    expect(receipt.OverriddenLayers).toEqual(['core-mj']);

    // Also flagged when verification fails before execution
    const failReceiptPath = join(dir, 'overrides-fail-receipt.json');
    class DirtyGitCmd extends TestEstateCertify {
      protected override createGitRunner(): GitRunner {
        return (args) => (args[0] === 'rev-parse' ? TEST_SHA_A : ' M dirty.ts');
      }
    }
    const failCmd = new DirtyGitCmd(
      ['--ref=HEAD', `--layer-overrides=${overridesPath}`, `--receipt-out=${failReceiptPath}`],
      config,
    );
    vi.spyOn(failCmd, 'log').mockImplementation(() => undefined);
    vi.spyOn(failCmd, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT_${code}`);
    }) as never);
    await expect(failCmd.run()).rejects.toThrow('EXIT_1');
    const failReceipt = JSON.parse(await readFile(failReceiptPath, 'utf8'));
    expect(failReceipt.OverallStatus).toBe('failed');
    expect(failReceipt.UsedLayerOverrides).toBe(true);
    expect(failReceipt.OverriddenLayers).toEqual(['core-mj']);
  });

  it('C2 F-1: fails closed when a selected layer has no verification step even with provisioning enabled', () => {
    // Provisioning-only layer (no SuiteNames, no benchmark, no ui-regression)
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        SkipProvision: false,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
            {
              AppSlug: 'prov-only-app',
              Layer: 1,
              DependsOn: ['core-mj'],
              Repo: 'https://github.com/MemberJunction/prov-only-app',
            },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/prov-only-app.*zero verification steps/);

    // Provisioning + world-seed only (still NOT a verification step)
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        SkipProvision: false,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
            {
              AppSlug: 'seed-only-app',
              Layer: 1,
              DependsOn: ['core-mj'],
              Repo: 'https://github.com/MemberJunction/seed-only-app',
              WorldSeedScript: './seed.mjs',
            },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/seed-only-app.*zero verification steps/);
  });

  it('C2 F-2: emits valid host-root app-install sources verified by NormalizeAppSource and rejects invalid sources at plan time', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c2-f2-'));
    tempDirs.push(dir);
    const hostRoot = join(dir, 'host-mj');
    const siblingRepo = join(dir, 'sibling-app');
    const inRootApp = join(hostRoot, 'openapps', 'local-app');
    await mkdir(hostRoot, { recursive: true });
    await mkdir(siblingRepo, { recursive: true });
    await mkdir(inRootApp, { recursive: true });
    await writeFile(join(siblingRepo, 'mj.config.cjs'), 'module.exports = {};\n', 'utf8');
    await writeFile(
      join(siblingRepo, 'mj-app.json'),
      JSON.stringify({
        name: 'mj-sibling-app',
        repository: 'https://github.com/MemberJunction/mj-sibling-app',
        certification: {
          suiteNames: ['sibling-it'],
          appInstallSource: 'https://github.com/MemberJunction/mj-sibling-app',
        },
      }),
      'utf8',
    );
    await writeFile(
      join(inRootApp, 'mj-app.json'),
      JSON.stringify({
        name: 'mj-local-app',
        certification: {
          suiteNames: ['local-it'],
        },
      }),
      'utf8',
    );

    const siblingDag = await DiscoverOpenAppDagFromRepos({ RepoPaths: [siblingRepo] });
    expect(siblingDag.Layers.find((l) => l.AppSlug === 'mj-sibling-app')?.AppInstallSource).toBe(
      'https://github.com/MemberJunction/mj-sibling-app',
    );

    const siblingPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      HostRoot: hostRoot,
      Dag: {
        SchemaVersion: 1,
        Layers: siblingDag.Layers.map((l) =>
          l.AppSlug === 'mj-sibling-app' ? { ...l, CurrentSha: TEST_SHA_B } : l,
        ),
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const siblingInstall = siblingPlan.Layers
      .find((l) => l.AppSlug === 'mj-sibling-app')!
      .Steps.find((s) => s.Kind === 'app-install')!;
    // ALWAYS runs from hostRoot (even though siblingRepo has its own mj.config.cjs!)
    expect(siblingInstall.Cwd).toBe(path.resolve(hostRoot));
    expect(siblingInstall.Args).toEqual([
      'app',
      'install',
      'https://github.com/MemberJunction/mj-sibling-app',
      '--ref',
      TEST_SHA_B,
      '--non-interactive',
    ]);
    expect(NormalizeAppSource(siblingInstall.Args[2], hostRoot)).toEqual({
      Success: true,
      Source: 'https://github.com/MemberJunction/mj-sibling-app',
    });
    expect(ParseGitHubUrl(siblingInstall.Args[2])).not.toBeNull();

    // Sibling repo with no explicit appInstallSource still emits repository URL pinned with --ref <sha>
    const noExplicitDag = await DiscoverOpenAppDagFromRepos({ RepoPaths: [siblingRepo] });
    const strippedLayers = noExplicitDag.Layers.map((l) =>
      l.AppSlug === 'mj-sibling-app'
        ? { ...l, AppInstallSource: undefined, CurrentSha: TEST_SHA_C }
        : l,
    );
    const repoUrlPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      HostRoot: hostRoot,
      Dag: { SchemaVersion: 1, Layers: strippedLayers },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const repoUrlInstall = repoUrlPlan.Layers
      .find((l) => l.AppSlug === 'mj-sibling-app')!
      .Steps.find((s) => s.Kind === 'app-install')!;
    expect(repoUrlInstall.Cwd).toBe(path.resolve(hostRoot));
    expect(repoUrlInstall.Args).toEqual([
      'app',
      'install',
      'https://github.com/MemberJunction/mj-sibling-app',
      '--ref',
      TEST_SHA_C,
      '--non-interactive',
    ]);
    expect(NormalizeAppSource(repoUrlInstall.Args[2], hostRoot).Success).toBe(true);

    // In-root workspace app emits file: locator accepted by NormalizeAppSource
    const localDag = await DiscoverOpenAppDagFromRepos({ RepoPaths: [inRootApp] });
    const localPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      HostRoot: hostRoot,
      Dag: localDag,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const localInstall = localPlan.Layers
      .find((l) => l.AppSlug === 'mj-local-app')!
      .Steps.find((s) => s.Kind === 'app-install')!;
    expect(localInstall.Cwd).toBe(path.resolve(hostRoot));
    expect(localInstall.Args).toEqual(['app', 'install', 'file:openapps/local-app', '--non-interactive']);
    expect(NormalizeAppSource(localInstall.Args[2], hostRoot)).toEqual({
      Success: true,
      Source: 'file:openapps/local-app',
    });

    // Rejects sibling folder outside hostRoot when explicitly given as AppInstallSource
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        HostRoot: hostRoot,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
            {
              AppSlug: 'outside-app',
              Layer: 1,
              DependsOn: ['core-mj'],
              AppInstallSource: siblingRepo,
              SuiteNames: ['outside-it'],
            },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/Invalid AppInstallSource.*outside the repository root/);

    // Rejects bare AppSlug as AppInstallSource
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        HostRoot: hostRoot,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
            {
              AppSlug: 'bare-slug-app',
              Layer: 1,
              DependsOn: ['core-mj'],
              AppInstallSource: 'bare-slug-app',
              SuiteNames: ['bare-it'],
            },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/Invalid AppInstallSource 'bare-slug-app'/);
  });

  it('C2 F-3: resolves MetadataDir, TestMetadataDirs, and MigrationsDir against layer RepoDir across discovery, overrides, and planner without mj.config.cjs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c2-f3-'));
    tempDirs.push(dir);
    const hostRoot = join(dir, 'host-mj');
    const appNoConfig = join(dir, 'app-no-config');
    const appMinimal = join(dir, 'app-minimal');
    await mkdir(hostRoot, { recursive: true });
    await mkdir(join(appNoConfig, 'custom-meta'), { recursive: true });
    await mkdir(join(appNoConfig, 'test-meta'), { recursive: true });
    await mkdir(join(appNoConfig, 'db', 'migrations'), { recursive: true });
    await mkdir(appMinimal, { recursive: true });
    await writeFile(
      join(appNoConfig, 'mj-app.json'),
      JSON.stringify({
        name: 'mj-app-no-config',
        repository: 'https://github.com/MemberJunction/mj-app-no-config',
        schema: { name: '__MyApp' },
        certification: {
          suiteNames: ['myapp-it'],
          metadataDir: './custom-meta',
          testMetadataDirs: ['./test-meta'],
          migrationsDir: './db/migrations',
        },
      }),
      'utf8',
    );
    await writeFile(
      join(appMinimal, 'mj-app.json'),
      JSON.stringify({
        name: 'mj-app-minimal',
        repository: 'https://github.com/MemberJunction/mj-app-minimal',
        certification: {
          suiteNames: ['minimal-it'],
        },
      }),
      'utf8',
    );

    const dag = await DiscoverOpenAppDagFromRepos({ RepoPaths: [appNoConfig, appMinimal] });
    const appLayer = dag.Layers.find((l) => l.AppSlug === 'mj-app-no-config')!;
    expect(appLayer.SchemaName).toBe('__MyApp');
    expect(appLayer.MetadataDir).toBe(path.resolve(appNoConfig, 'custom-meta'));
    expect(appLayer.TestMetadataDirs).toEqual([path.resolve(appNoConfig, 'test-meta')]);
    expect(appLayer.MigrationsDir).toBe(path.resolve(appNoConfig, 'db/migrations'));

    // Overrides also resolve relative paths against the layer's RepoDir
    const overriddenDag = ApplyEstateLayerOverrides(dag, {
      'mj-app-minimal': {
        MetadataDir: './ovr-meta',
        TestMetadataDirs: ['./ovr-test-meta'],
        MigrationsDir: './ovr-migrations',
        SchemaName: '__Minimal',
      },
    });
    const ovrLayer = overriddenDag.Layers.find((l) => l.AppSlug === 'mj-app-minimal')!;
    expect(ovrLayer.MetadataDir).toBe(path.resolve(appMinimal, 'ovr-meta'));
    expect(ovrLayer.TestMetadataDirs).toEqual([path.resolve(appMinimal, 'ovr-test-meta')]);
    expect(ovrLayer.MigrationsDir).toBe(path.resolve(appMinimal, 'ovr-migrations'));

    // App without mj.config.cjs runs migrate/sync-push from hostRoot with absolute app paths and --schema
    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      HostRoot: hostRoot,
      Dag: dag,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const appSteps = plan.Layers.find((l) => l.AppSlug === 'mj-app-no-config')!.Steps;
    const migrateStep = appSteps.find((s) => s.Kind === 'migrate')!;
    expect(migrateStep.Cwd).toBe(path.resolve(hostRoot));
    expect(migrateStep.Args).toEqual([
      'migrate',
      '--schema',
      '__MyApp',
      '--dir',
      path.resolve(appNoConfig, 'db/migrations'),
    ]);
    const primarySync = appSteps.find((s) => s.StepId === 'mj-app-no-config:mssql:sync-push')!;
    expect(primarySync.Cwd).toBe(path.resolve(hostRoot));
    expect(primarySync.Args).toEqual([
      'sync',
      'push',
      '--dir',
      path.resolve(appNoConfig, 'custom-meta'),
      '--ci',
    ]);
    const testSync = appSteps.find((s) => s.StepId === 'mj-app-no-config:mssql:sync-push-test-1')!;
    expect(testSync.Args).toEqual([
      'sync',
      'push',
      '--dir',
      path.resolve(appNoConfig, 'test-meta'),
      '--ci',
    ]);

    // Minimal app with no MigrationsDir and no metadata/ folder must NOT emit bare core migrate or core metadata sync-push
    const minimalSteps = plan.Layers.find((l) => l.AppSlug === 'mj-app-minimal')!.Steps;
    expect(minimalSteps.some((s) => s.Kind === 'migrate')).toBe(false);
    expect(minimalSteps.some((s) => s.Kind === 'sync-push')).toBe(false);
    expect(minimalSteps.some((s) => s.Kind === 'app-install')).toBe(true);
    expect(minimalSteps.some((s) => s.Kind === 'rls-reconcile')).toBe(true);

    // Direct BuildEstateCertPlan call also resolves relative paths against layer.RepoDir
    const directPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      HostRoot: hostRoot,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'mj-direct',
            Layer: 0,
            DependsOn: [],
            Repo: 'https://github.com/MemberJunction/mj-direct',
            RepoDir: appNoConfig,
            MigrationsDir: './db/migrations',
            MetadataDir: './custom-meta',
            TestMetadataDirs: ['./test-meta'],
            SuiteNames: ['direct-it'],
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const directSteps = directPlan.Layers[0].Steps;
    expect(directSteps.find((s) => s.Kind === 'migrate')!.Args).toEqual([
      'migrate',
      '--dir',
      path.resolve(appNoConfig, 'db/migrations'),
    ]);
    expect(directSteps.find((s) => s.StepId === 'mj-direct:mssql:sync-push')!.Args).toEqual([
      'sync',
      'push',
      '--dir',
      path.resolve(appNoConfig, 'custom-meta'),
      '--ci',
    ]);
    expect(directSteps.find((s) => s.StepId === 'mj-direct:mssql:sync-push-test-1')!.Args).toEqual([
      'sync',
      'push',
      '--dir',
      path.resolve(appNoConfig, 'test-meta'),
      '--ci',
    ]);
  });

  it('C2 F-4: DEFAULT_ESTATE_DAG syncs metadata-optional/integration-test before codegen and rls-reconcile', () => {
    expect(DEFAULT_ESTATE_DAG.Layers[0].TestMetadataDirs).toContain('metadata-optional/integration-test');
    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: DEFAULT_ESTATE_DAG,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const steps = plan.Layers[0].Steps.filter((s) => s.Dialect === 'mssql');
    const itMetaIdx = steps.findIndex(
      (s) =>
        s.Kind === 'sync-push' &&
        s.Args.includes('metadata-optional/integration-test'),
    );
    const codegenIdx = steps.findIndex((s) => s.Kind === 'codegen');
    const rlsIdx = steps.findIndex((s) => s.Kind === 'rls-reconcile');
    expect(itMetaIdx).toBeGreaterThan(-1);
    expect(steps[itMetaIdx].Args).toEqual([
      'sync',
      'push',
      '--dir',
      'metadata-optional/integration-test',
      '--ci',
    ]);
    expect(itMetaIdx).toBeLessThan(codegenIdx);
    expect(itMetaIdx).toBeLessThan(rlsIdx);
  });

  it('C2 F-5: rejects non-core layers without RepoDir on non-dry-run unless marked HostBacked with matching host HEAD SHA', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c2-f5-'));
    tempDirs.push(dir);
    const cleanHostGit: GitRunner = (args) => (args[0] === 'rev-parse' ? TEST_SHA_A : '');

    // 1) Non-core layer without RepoDir and without HostBacked fails even with a fabricated 40-hex CurrentSha
    const unverifiedRes = VerifyLayerRepositories(
      {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          {
            AppSlug: 'ghost-app',
            Layer: 1,
            DependsOn: ['core-mj'],
            CurrentSha: TEST_SHA_C,
            SuiteNames: ['ghost-it'],
          },
        ],
      },
      undefined,
      TEST_SHA_A,
      true,
      false,
      cleanHostGit,
    );
    expect(unverifiedRes.ErrorMessage).toContain('ghost-app');
    expect(unverifiedRes.ErrorMessage).toContain('HostBacked');
    const ghostReceipt = unverifiedRes.FailedLayerReceipts.find((r) => r.AppSlug === 'ghost-app')!;
    expect(ghostReceipt.Status).toBe('failed');
    expect(ghostReceipt.CleanTree).toBe(false);

    // Dry-run does NOT falsely stamp hostCleanTree onto an uninspected non-core layer
    const dryUnverifiedRes = VerifyLayerRepositories(
      {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          { AppSlug: 'ghost-app', Layer: 1, DependsOn: ['core-mj'], SuiteNames: ['ghost-it'] },
        ],
      },
      undefined,
      TEST_SHA_A,
      true,
      true,
      cleanHostGit,
    );
    expect(dryUnverifiedRes.ErrorMessage).toBeUndefined();
    expect(dryUnverifiedRes.Dag.Layers.find((l) => l.AppSlug === 'ghost-app')?.CleanTree).toBeUndefined();

    // 2) HostBacked: true passes when CurrentSha equals host HEAD (or is omitted)
    const hostBackedOk = VerifyLayerRepositories(
      {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          {
            AppSlug: 'embedded-app',
            Layer: 1,
            DependsOn: ['core-mj'],
            HostBacked: true,
            CurrentSha: TEST_SHA_A,
            SuiteNames: ['embedded-it'],
          },
        ],
      },
      undefined,
      TEST_SHA_A,
      true,
      false,
      cleanHostGit,
    );
    expect(hostBackedOk.ErrorMessage).toBeUndefined();
    const embeddedLayer = hostBackedOk.Dag.Layers.find((l) => l.AppSlug === 'embedded-app')!;
    expect(embeddedLayer.CurrentSha).toBe(TEST_SHA_A);
    expect(embeddedLayer.CleanTree).toBe(true);

    // 3) HostBacked: true rejects mismatched 40-hex CurrentSha with a failed layer receipt naming the layer
    const hostBackedMismatchDag = join(dir, 'host-backed-mismatch.json');
    const hostBackedReceiptPath = join(dir, 'host-backed-mismatch-receipt.json');
    await writeFile(
      hostBackedMismatchDag,
      JSON.stringify({
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          {
            AppSlug: 'embedded-app',
            Layer: 1,
            DependsOn: ['core-mj'],
            HostBacked: true,
            CurrentSha: TEST_SHA_B,
            SuiteNames: ['embedded-it'],
          },
        ],
      }),
      'utf8',
    );
    const config = await Config.load();
    class MockHostCmd extends TestEstateCertify {
      protected override createGitRunner(): GitRunner {
        return cleanHostGit;
      }
      protected override createStepRunner(): EstateStepRunner {
        return async () => ({ Status: 'passed', DurationMs: 1 });
      }
    }
    const mismatchCmd = new MockHostCmd(
      ['--ref=HEAD', `--dag-config=${hostBackedMismatchDag}`, `--receipt-out=${hostBackedReceiptPath}`],
      config,
    );
    vi.spyOn(mismatchCmd, 'log').mockImplementation(() => undefined);
    vi.spyOn(mismatchCmd, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT_${code}`);
    }) as never);
    await expect(mismatchCmd.run()).rejects.toThrow('EXIT_1');
    const mismatchReceipt = JSON.parse(await readFile(hostBackedReceiptPath, 'utf8'));
    expect(mismatchReceipt.OverallStatus).toBe('failed');
    expect(mismatchReceipt.VerificationError).toContain('embedded-app');
    expect(mismatchReceipt.VerificationError).toContain(TEST_SHA_B);
    expect(mismatchReceipt.VerificationError).toContain(TEST_SHA_A);
    expect(mismatchReceipt.Layers.find((l: { AppSlug: string }) => l.AppSlug === 'embedded-app')?.Status).toBe('failed');
  });

  it('C3 F-6: replays core and transitive upstream provisioning at verified SHAs into an isolated non-core layer DB', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c3-f6-'));
    tempDirs.push(dir);
    const hostRoot = join(dir, 'host-mj');
    const commonMigrations = join(dir, 'common', 'migrations');
    const commonMigrationsPg = join(dir, 'common', 'migrations-pg');
    const ordersMigrations = join(dir, 'orders', 'migrations');
    const ordersMigrationsPg = join(dir, 'orders', 'migrations-pg');
    await mkdir(hostRoot, { recursive: true });
    await mkdir(commonMigrations, { recursive: true });
    await mkdir(commonMigrationsPg, { recursive: true });
    await mkdir(ordersMigrations, { recursive: true });
    await mkdir(ordersMigrationsPg, { recursive: true });

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql', 'postgres'],
      BenchEnabled: false,
      HostRoot: hostRoot,
      IsolateLayerDatabases: true,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'core-mj',
            Layer: 0,
            DependsOn: [],
            CurrentSha: TEST_SHA_A,
            SuiteNames: ['core-it'],
          },
          {
            AppSlug: 'bizapps-common',
            Layer: 1,
            DependsOn: ['core-mj'],
            Repo: 'https://github.com/MemberJunction/bizapps-common',
            CurrentSha: TEST_SHA_B,
            MigrationsDir: commonMigrations,
            SchemaName: '__Common',
            SuiteNames: ['common-it'],
          },
          {
            AppSlug: 'bizapps-orders',
            Layer: 2,
            DependsOn: ['bizapps-common'],
            Repo: 'https://github.com/MemberJunction/bizapps-orders',
            CurrentSha: TEST_SHA_C,
            MigrationsDir: ordersMigrations,
            SchemaName: '__Orders',
            SuiteNames: ['orders-it'],
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const ordersLayer = plan.Layers.find((l) => l.AppSlug === 'bizapps-orders')!;
    const ordersMssql = ordersLayer.Steps.filter((s) => s.Dialect === 'mssql');
    expect(ordersMssql.map((s) => s.StepId)).toEqual([
      'bizapps-orders:bootstrap-core-mj:mssql:migrate',
      'bizapps-orders:bootstrap-core-mj:mssql:sync-push',
      'bizapps-orders:bootstrap-core-mj:mssql:codegen',
      'bizapps-orders:bootstrap-bizapps-common:mssql:migrate',
      'bizapps-orders:bootstrap-bizapps-common:mssql:codegen',
      'bizapps-orders:bootstrap-bizapps-common:mssql:app-install',
      'bizapps-orders:bootstrap-bizapps-common:mssql:rls-reconcile',
      'bizapps-orders:mssql:migrate',
      'bizapps-orders:mssql:codegen',
      'bizapps-orders:mssql:app-install',
      'bizapps-orders:mssql:rls-reconcile',
      'bizapps-orders:mssql:integration-tests',
    ]);
    // Every bootstrap step targets bizapps-orders's own isolated DB and runs from hostRoot
    for (const step of ordersMssql.slice(0, 7)) {
      expect(step.Env.DB_DATABASE).toBe('mj_cert_bizapps_orders');
      expect(step.Cwd).toBe(path.resolve(hostRoot));
      expect(step.AppSlug).toBe('bizapps-orders');
    }
    // Upstream app-install pins bizapps-common's verified SHA (TEST_SHA_B), NOT orders' SHA
    const commonReplayInstall = ordersMssql.find(
      (s) => s.StepId === 'bizapps-orders:bootstrap-bizapps-common:mssql:app-install',
    )!;
    expect(commonReplayInstall.Args).toEqual([
      'app',
      'install',
      'https://github.com/MemberJunction/bizapps-common',
      '--ref',
      TEST_SHA_B,
      '--non-interactive',
    ]);

    // Postgres isolated DB also sets PG_DATABASE and resolves -pg dir for upstream & self
    const ordersPg = ordersLayer.Steps.filter((s) => s.Dialect === 'postgres');
    const corePgBootstrap = ordersPg.find((s) => s.StepId === 'bizapps-orders:bootstrap-core-mj:postgres:migrate')!;
    expect(corePgBootstrap.Env.DB_DATABASE).toBe('mj_cert_bizapps_orders');
    expect(corePgBootstrap.Env.PG_DATABASE).toBe('mj_cert_bizapps_orders');
    const commonPgBootstrap = ordersPg.find((s) => s.StepId === 'bizapps-orders:bootstrap-bizapps-common:postgres:migrate')!;
    expect(commonPgBootstrap.Args).toEqual(['migrate', '--schema', '__Common', '--dir', commonMigrationsPg]);

    // Non-core layer sharing core-mj's DB must NOT replay core bootstrap
    const sharedPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      HostRoot: hostRoot,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], DbDatabase: 'shared_db', SuiteNames: ['core-it'] },
          {
            AppSlug: 'bizapps-shared',
            Layer: 1,
            DependsOn: ['core-mj'],
            DbDatabase: 'shared_db',
            Repo: 'https://github.com/MemberJunction/bizapps-shared',
            SuiteNames: ['shared-it'],
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const sharedSteps = sharedPlan.Layers.find((l) => l.AppSlug === 'bizapps-shared')!.Steps;
    expect(sharedSteps.some((s) => s.StepId.includes('bootstrap-'))).toBe(false);
  });

  it('C3 F-7: serializes every app-install step on a dedicated host-root mutex across distinct isolated DBs while running DB steps in parallel', async () => {
    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Concurrency: 4,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'app-a',
            Layer: 1,
            DependsOn: [],
            Repo: 'https://github.com/MemberJunction/app-a',
            DbDatabase: 'mj_distinct_a',
            SuiteNames: ['a-it'],
          },
          {
            AppSlug: 'app-b',
            Layer: 1,
            DependsOn: [],
            Repo: 'https://github.com/MemberJunction/app-b',
            DbDatabase: 'mj_distinct_b',
            SuiteNames: ['b-it'],
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    let activeAppInstalls = 0;
    let maxAppInstalls = 0;
    let activeTests = 0;
    let maxTests = 0;
    const events: string[] = [];

    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      Concurrency: 4,
      StepRunner: async (step) => {
        if (step.Kind === 'app-install') {
          activeAppInstalls += 1;
          maxAppInstalls = Math.max(maxAppInstalls, activeAppInstalls);
          events.push(`install-start:${step.AppSlug}`);
          await new Promise((r) => setTimeout(r, 35));
          events.push(`install-end:${step.AppSlug}`);
          activeAppInstalls -= 1;
        } else if (step.Kind === 'integration-tests') {
          activeTests += 1;
          maxTests = Math.max(maxTests, activeTests);
          await new Promise((r) => setTimeout(r, 35));
          activeTests -= 1;
        }
        return { Status: 'passed', DurationMs: 5 };
      },
    });

    expect(receipt.OverallStatus).toBe('passed');
    expect(maxAppInstalls).toBe(1);
    expect(maxTests).toBe(2);
    expect(events).toHaveLength(4);
    expect(events[0].startsWith('install-start:')).toBe(true);
    expect(events[1].startsWith('install-end:')).toBe(true);
    expect(events[2].startsWith('install-start:')).toBe(true);
    expect(events[3].startsWith('install-end:')).toBe(true);
  });

  it('C3 F-8: defaults MigrationsDir from mj-app.json migrations.directory and schedules app-install before sync-push when no migrate step exists', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c3-f8-mig-'));
    tempDirs.push(dir);
    const hostRoot = join(dir, 'host-mj');
    const appWithStdMigrations = join(dir, 'app-std-mig');
    const appNoMigrate = join(dir, 'app-no-mig');
    await mkdir(hostRoot, { recursive: true });
    await mkdir(join(appWithStdMigrations, 'db-mig'), { recursive: true });
    await mkdir(join(appWithStdMigrations, 'db-mig-pg'), { recursive: true });
    await mkdir(join(appWithStdMigrations, 'metadata'), { recursive: true });
    await mkdir(join(appNoMigrate, 'metadata'), { recursive: true });

    await writeFile(
      join(appWithStdMigrations, 'mj-app.json'),
      JSON.stringify({
        name: 'mj-app-std-mig',
        repository: 'https://github.com/MemberJunction/mj-app-std-mig',
        schema: { name: '__StdMig' },
        migrations: { directory: 'db-mig', engine: 'skyway' },
        certification: {
          suiteNames: ['std-mig-it'],
        },
      }),
      'utf8',
    );
    await writeFile(
      join(appNoMigrate, 'mj-app.json'),
      JSON.stringify({
        name: 'mj-app-no-mig',
        repository: 'https://github.com/MemberJunction/mj-app-no-mig',
        certification: {
          suiteNames: ['no-mig-it'],
        },
      }),
      'utf8',
    );

    const dag = await DiscoverOpenAppDagFromRepos({ RepoPaths: [appWithStdMigrations, appNoMigrate] });
    const stdLayer = dag.Layers.find((l) => l.AppSlug === 'mj-app-std-mig')!;
    expect(stdLayer.MigrationsDir).toBe(path.resolve(appWithStdMigrations, 'db-mig'));

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql', 'postgres'],
      BenchEnabled: false,
      HostRoot: hostRoot,
      Dag: dag,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    // App with migrations.directory: migrate STRICTLY precedes sync-push on both dialects
    const stdMssql = plan.Layers.find((l) => l.AppSlug === 'mj-app-std-mig')!.Steps.filter((s) => s.Dialect === 'mssql');
    const stdMigrateIdx = stdMssql.findIndex((s) => s.Kind === 'migrate');
    const stdSyncIdx = stdMssql.findIndex((s) => s.Kind === 'sync-push');
    expect(stdMigrateIdx).toBeGreaterThan(-1);
    expect(stdSyncIdx).toBeGreaterThan(stdMigrateIdx);
    expect(stdMssql[stdMigrateIdx].Args).toEqual([
      'migrate',
      '--schema',
      '__StdMig',
      '--dir',
      path.resolve(appWithStdMigrations, 'db-mig'),
    ]);

    // App with NO migrate step: app-install STRICTLY precedes sync-push
    const noMigMssql = plan.Layers.find((l) => l.AppSlug === 'mj-app-no-mig')!.Steps.filter((s) => s.Dialect === 'mssql');
    expect(noMigMssql.some((s) => s.Kind === 'migrate')).toBe(false);
    const noMigInstallIdx = noMigMssql.findIndex((s) => s.Kind === 'app-install');
    const noMigSyncIdx = noMigMssql.findIndex((s) => s.Kind === 'sync-push');
    expect(noMigInstallIdx).toBeGreaterThan(-1);
    expect(noMigSyncIdx).toBeGreaterThan(noMigInstallIdx);
  });

  it('C3 F-9: resolves <migrationsDir>-pg for postgres, checks --dir for both dialects, fails when missing, and supports MigrationsDirByDialect', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c3-f9-'));
    tempDirs.push(dir);
    const hostRoot = join(dir, 'host-mj');
    const appDir = join(dir, 'app-dialects');
    const customPgDir = join(appDir, 'custom-pg-sql');
    await mkdir(hostRoot, { recursive: true });
    await mkdir(join(appDir, 'migrations'), { recursive: true });
    await mkdir(customPgDir, { recursive: true });

    // Missing migrations-pg MUST fail cleanly at plan time for postgres
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql', 'postgres'],
        BenchEnabled: false,
        HostRoot: hostRoot,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            {
              AppSlug: 'core-mj',
              Layer: 0,
              DependsOn: [],
              SuiteNames: ['core-it'],
            },
            {
              AppSlug: 'missing-pg-app',
              Layer: 1,
              DependsOn: ['core-mj'],
              Repo: 'https://github.com/MemberJunction/missing-pg-app',
              RepoDir: appDir,
              MigrationsDir: './migrations',
              SuiteNames: ['missing-pg-it'],
            },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/missing PostgreSQL migrations directory.*migrations-pg/);

    // Explicit MigrationsDirByDialect.postgres overrides the default -pg derivation
    const overridePlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql', 'postgres'],
      BenchEnabled: false,
      HostRoot: hostRoot,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          {
            AppSlug: 'custom-pg-app',
            Layer: 1,
            DependsOn: ['core-mj'],
            Repo: 'https://github.com/MemberJunction/custom-pg-app',
            RepoDir: appDir,
            MigrationsDir: './migrations',
            MigrationsDirByDialect: { postgres: './custom-pg-sql' },
            SuiteNames: ['custom-pg-it'],
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const customSteps = overridePlan.Layers.find((l) => l.AppSlug === 'custom-pg-app')!.Steps;
    expect(customSteps.find((s) => s.Dialect === 'mssql' && s.Kind === 'migrate')!.Args).toEqual([
      'migrate',
      '--dir',
      path.resolve(appDir, 'migrations'),
    ]);
    expect(customSteps.find((s) => s.Dialect === 'postgres' && s.Kind === 'migrate')!.Args).toEqual([
      'migrate',
      '--dir',
      customPgDir,
    ]);

    // Standard sibling migrations-pg directory resolves automatically for postgres
    await mkdir(join(appDir, 'migrations-pg'), { recursive: true });
    const bothPlan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql', 'postgres'],
      BenchEnabled: false,
      HostRoot: hostRoot,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          {
            AppSlug: 'dual-dialect-app',
            Layer: 1,
            DependsOn: ['core-mj'],
            Repo: 'https://github.com/MemberJunction/dual-dialect-app',
            RepoDir: appDir,
            MigrationsDir: './migrations',
            SuiteNames: ['dual-it'],
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });
    const dualSteps = bothPlan.Layers.find((l) => l.AppSlug === 'dual-dialect-app')!.Steps;
    expect(dualSteps.find((s) => s.Dialect === 'mssql' && s.Kind === 'migrate')!.Args).toEqual([
      'migrate',
      '--dir',
      path.resolve(appDir, 'migrations'),
    ]);
    expect(dualSteps.find((s) => s.Dialect === 'postgres' && s.Kind === 'migrate')!.Args).toEqual([
      'migrate',
      '--dir',
      path.resolve(appDir, 'migrations-pg'),
    ]);
  });

  it('C3 F-10: runs all provisioning steps from host root cwd even when RepoDir has mj.config.cjs, keeping RepoDir for tests/seeding', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c3-f10-'));
    tempDirs.push(dir);
    const hostRoot = join(dir, 'host-mj');
    const appWithConfig = join(dir, 'app-with-config');
    await mkdir(hostRoot, { recursive: true });
    await mkdir(join(appWithConfig, 'migrations'), { recursive: true });
    await mkdir(join(appWithConfig, 'metadata'), { recursive: true });
    await writeFile(join(appWithConfig, 'mj.config.cjs'), 'module.exports = {};\n', 'utf8');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: true,
      HostRoot: hostRoot,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'configured-app',
            Layer: 0,
            DependsOn: [],
            Repo: 'https://github.com/MemberJunction/configured-app',
            RepoDir: appWithConfig,
            MigrationsDir: './migrations',
            WorldSeedScript: './seed.mjs',
            SuiteNames: ['cfg-it'],
            BenchmarkSuiteName: 'cfg-bench',
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const steps = plan.Layers[0].Steps;
    for (const kind of ['migrate', 'sync-push', 'codegen', 'rls-reconcile'] as const) {
      expect(steps.find((s) => s.Kind === kind)?.Cwd).toBe(path.resolve(hostRoot));
    }
    expect(steps.find((s) => s.Kind === 'world-seed')?.Cwd).toBe(path.resolve(appWithConfig));
    expect(steps.find((s) => s.Kind === 'integration-tests')?.Cwd).toBe(path.resolve(appWithConfig));
    expect(steps.find((s) => s.Kind === 'benchmark')?.Cwd).toBe(path.resolve(appWithConfig));
  });

  it('C3 F-11: catches BuildEstateCertPlan errors and overwrites any stale passing receipt with a failed receipt containing VerificationError', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c3-f11-'));
    tempDirs.push(dir);
    const receiptPath = join(dir, 'release-cert-receipt.json');
    const dagPath = join(dir, 'bad-plan-dag.json');
    await writeFile(receiptPath, JSON.stringify({ OverallStatus: 'passed', ReceiptHash: 'stale' }), 'utf8');
    await writeFile(
      dagPath,
      JSON.stringify({
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], HostBacked: true, SuiteNames: ['core-it'] },
          {
            AppSlug: 'no-verify-app',
            Layer: 1,
            DependsOn: ['core-mj'],
            HostBacked: true,
            Repo: 'https://github.com/MemberJunction/no-verify-app',
          },
        ],
      }),
      'utf8',
    );

    const config = await Config.load();
    class CleanGitCmd extends TestEstateCertify {
      protected override createGitRunner(): GitRunner {
        return (args) => (args[0] === 'rev-parse' ? TEST_SHA_A : '');
      }
      protected override createStepRunner(): EstateStepRunner {
        return async () => ({ Status: 'passed', DurationMs: 1 });
      }
    }

    const cmd = new CleanGitCmd(
      ['--ref=HEAD', '--dialects=mssql', `--dag-config=${dagPath}`, `--receipt-out=${receiptPath}`],
      config,
    );
    vi.spyOn(cmd, 'log').mockImplementation(() => undefined);
    vi.spyOn(cmd, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT_${code}`);
    }) as never);

    await expect(cmd.run()).rejects.toThrow('EXIT_1');
    const written = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(written.OverallStatus).toBe('failed');
    expect(written.VerificationError).toContain('no-verify-app');
    expect(written.VerificationError).toContain('zero verification steps');
    expect(written.ReceiptHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('C3 F-12: passes --untracked-files=all explicitly in both host and per-layer git status --porcelain calls', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-c3-f12-'));
    tempDirs.push(dir);
    const repoDir = join(dir, 'layer-repo');
    await mkdir(repoDir, { recursive: true });

    const statusCalls: Array<{ Args: readonly string[]; Cwd?: string }> = [];
    const spyGit: GitRunner = (args, cwd) => {
      if (args[0] === 'status') {
        statusCalls.push({ Args: [...args], Cwd: cwd });
        return '';
      }
      return TEST_SHA_A;
    };

    const refRes = VerifyRefAndWorkingTree('HEAD', false, spyGit);
    expect(refRes.ErrorMessage).toBeUndefined();
    const layerRes = VerifyLayerRepositories(
      {
        SchemaVersion: 1,
        Layers: [
          { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
          { AppSlug: 'layer-a', Layer: 1, DependsOn: ['core-mj'], RepoDir: repoDir, SuiteNames: ['a-it'] },
        ],
      },
      undefined,
      TEST_SHA_A,
      true,
      false,
      spyGit,
    );
    expect(layerRes.ErrorMessage).toBeUndefined();

    expect(statusCalls).toEqual([
      { Args: ['status', '--porcelain', '--untracked-files=all'], Cwd: undefined },
      { Args: ['status', '--porcelain', '--untracked-files=all'], Cwd: repoDir },
    ]);
  });

  it('C4 F-1: serializes all host-root-writing steps (sync-push, codegen, rls-reconcile, app-install) combined across IsolateLayerDatabases siblings while integration-tests run in parallel', async () => {
    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Concurrency: 2,
      IsolateLayerDatabases: true,
      Dag: {
        SchemaVersion: 1,
        IsolateLayerDatabases: true,
        Layers: [
          {
            AppSlug: 'app-alpha',
            Layer: 1,
            DependsOn: [],
            Repo: 'https://github.com/MemberJunction/app-alpha',
            MigrationsDir: './migrations',
            MetadataDir: './metadata',
            TestMetadataDirs: ['./test-meta'],
            SuiteNames: ['alpha-it'],
          },
          {
            AppSlug: 'app-beta',
            Layer: 1,
            DependsOn: [],
            Repo: 'https://github.com/MemberJunction/app-beta',
            MigrationsDir: './migrations',
            MetadataDir: './metadata',
            SuiteNames: ['beta-it'],
          },
        ],
      },
      GeneratedAt: '2026-12-23T00:00:00.000Z',
    });

    const alphaDb = plan.Layers.find((l) => l.AppSlug === 'app-alpha')!.Steps[0].Env.DB_DATABASE;
    const betaDb = plan.Layers.find((l) => l.AppSlug === 'app-beta')!.Steps[0].Env.DB_DATABASE;
    expect(alphaDb).toBeTruthy();
    expect(betaDb).toBeTruthy();
    expect(alphaDb).not.toBe(betaDb);

    const hostWritingKinds = new Set(['sync-push', 'codegen', 'rls-reconcile', 'app-install']);
    let hostInFlight = 0;
    let maxHostInFlight = 0;
    const seenHostKinds = new Set<string>();
    const hostKindsByApp = new Map<string, Set<string>>();

    let migrateInFlight = 0;
    let maxMigrateInFlight = 0;
    const migrateArrived = new Set<string>();
    let releaseMigrateBarrier!: () => void;
    const migrateBarrier = new Promise<void>((r) => {
      releaseMigrateBarrier = r;
    });

    let itInFlight = 0;
    let maxItInFlight = 0;
    const itArrived = new Set<string>();
    let releaseItBarrier!: () => void;
    const itBarrier = new Promise<void>((r) => {
      releaseItBarrier = r;
    });

    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      BaseEnv: {},
      StepRunner: async (step) => {
        if (step.Kind === 'migrate') {
          migrateInFlight += 1;
          maxMigrateInFlight = Math.max(maxMigrateInFlight, migrateInFlight);
          migrateArrived.add(step.AppSlug);
          if (migrateArrived.size === 2) {
            releaseMigrateBarrier();
          }
          await Promise.race([
            migrateBarrier,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('Isolated migrate steps did not run concurrently!')), 2_000),
            ),
          ]);
          migrateInFlight -= 1;
        } else if (hostWritingKinds.has(step.Kind)) {
          hostInFlight += 1;
          maxHostInFlight = Math.max(maxHostInFlight, hostInFlight);
          seenHostKinds.add(step.Kind);
          const appKinds = hostKindsByApp.get(step.AppSlug) ?? new Set<string>();
          appKinds.add(step.Kind);
          hostKindsByApp.set(step.AppSlug, appKinds);
          await new Promise((r) => setTimeout(r, 25));
          hostInFlight -= 1;
        } else if (step.Kind === 'integration-tests') {
          itInFlight += 1;
          maxItInFlight = Math.max(maxItInFlight, itInFlight);
          itArrived.add(step.AppSlug);
          if (itArrived.size === 2) {
            releaseItBarrier();
          }
          await Promise.race([
            itBarrier,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('Isolated integration-tests steps did not run concurrently!')), 2_000),
            ),
          ]);
          itInFlight -= 1;
        }
        return { Status: 'passed', DurationMs: 25 };
      },
    });

    expect(receipt.OverallStatus).toBe('passed');
    expect(seenHostKinds).toEqual(hostWritingKinds);
    expect(hostKindsByApp.get('app-alpha')).toEqual(hostWritingKinds);
    expect(hostKindsByApp.get('app-beta')).toEqual(hostWritingKinds);
    expect(maxHostInFlight).toBe(1);
    expect(maxMigrateInFlight).toBe(2);
    expect(maxItInFlight).toBe(2);
  });

  it('C2 N2: rejects empty suiteNames without a non-empty suiteWaiverReason at discovery and plan time', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-n2-reject-'));
    tempDirs.push(dir);

    // 1. mj-app.json certification.suiteNames: [] without suiteWaiverReason fails closed
    expect(() =>
      ParseOpenAppManifestJson(
        JSON.stringify({
          name: 'mj-app-empty-suites',
          certification: { suiteNames: [] },
        }),
        join(dir, 'empty-suites.json'),
        dir,
      ),
    ).toThrow(/suiteNames.*suiteWaiverReason/);

    // 2. mj-app.json certification.suiteNames: [] with whitespace-only suiteWaiverReason fails closed
    expect(() =>
      ParseOpenAppManifestJson(
        JSON.stringify({
          name: 'mj-app-blank-waiver',
          certification: { suiteNames: [], suiteWaiverReason: '   ' },
        }),
        join(dir, 'blank-waiver.json'),
        dir,
      ),
    ).toThrow(/suiteWaiverReason.*non-empty string/);

    // 3. Layer override clearing SuiteNames: [] without SuiteWaiverReason fails closed during DAG build
    expect(() =>
      BuildOpenAppDagFromManifests(
        [
          {
            AppSlug: 'mj-app-ovr',
            Dependencies: [],
            Certification: { SuiteNames: ['initial-it'] },
          },
        ],
        {
          LayerOverrides: {
            'mj-app-ovr': { SuiteNames: [] },
          },
        },
      ),
    ).toThrow(/mj-app-ovr.*SuiteNames.*SuiteWaiverReason/);

    // 4. Plan time rejects SuiteNames: [] even when another verification step (ui-regression) is configured
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        SkipProvision: true,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
            {
              AppSlug: 'ui-only-no-waiver',
              Layer: 1,
              DependsOn: ['core-mj'],
              Repo: 'https://github.com/MemberJunction/ui-only-no-waiver',
              SuiteNames: [],
              RegressionSuiteName: 'UI Smoke',
            },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/ui-only-no-waiver.*SuiteNames.*SuiteWaiverReason/);

    // 5. Plan time rejects whitespace-only SuiteWaiverReason
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        SkipProvision: true,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
            {
              AppSlug: 'blank-waiver-plan',
              Layer: 1,
              DependsOn: ['core-mj'],
              Repo: 'https://github.com/MemberJunction/blank-waiver-plan',
              SuiteNames: [],
              SuiteWaiverReason: '   ',
              RegressionSuiteName: 'UI Smoke',
            },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/blank-waiver-plan.*SuiteWaiverReason/);

    // 6. Plan time rejects SuiteNames: ['   '] (whitespace-only suite entry) without waiver
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        SkipProvision: true,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
            {
              AppSlug: 'whitespace-suite-entry',
              Layer: 1,
              DependsOn: ['core-mj'],
              Repo: 'https://github.com/MemberJunction/whitespace-suite-entry',
              SuiteNames: ['   '],
              RegressionSuiteName: 'UI Smoke',
            },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/whitespace-suite-entry.*SuiteNames.*SuiteWaiverReason/);

    // 7. Even with SuiteWaiverReason, a layer with zero planned steps total (SkipProvision + no bench/UI) fails closed
    expect(() =>
      BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        SkipProvision: true,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            { AppSlug: 'core-mj', Layer: 0, DependsOn: [], SuiteNames: ['core-it'] },
            {
              AppSlug: 'zero-step-waived',
              Layer: 1,
              DependsOn: ['core-mj'],
              Repo: 'https://github.com/MemberJunction/zero-step-waived',
              SuiteNames: [],
              SuiteWaiverReason: 'No runnable integration suite yet',
            },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      }),
    ).toThrow(/zero-step-waived.*zero steps/);
  });

  it('C2 N2: allows empty suiteNames with explicit suiteWaiverReason and records it in release-cert-receipt.json', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-n2-waiver-'));
    tempDirs.push(dir);
    const hostRoot = join(dir, 'host-mj');
    const waivedRepo = join(dir, 'mj-app-waived');
    const receiptPath = join(dir, 'release-cert-receipt.json');
    await mkdir(hostRoot, { recursive: true });
    await mkdir(waivedRepo, { recursive: true });

    const waiverReason = 'Declarative metadata-only package pending IT check bundle registration';
    await writeFile(
      join(waivedRepo, 'mj-app.json'),
      JSON.stringify({
        name: 'mj-app-waived',
        repository: 'https://github.com/MemberJunction/mj-app-waived',
        certification: {
          suiteNames: [],
          suiteWaiverReason: `  ${waiverReason}  `,
        },
      }),
      'utf8',
    );

    const dag = await DiscoverOpenAppDagFromRepos({ RepoPaths: [waivedRepo] });
    const discoveredWaived = dag.Layers.find((l) => l.AppSlug === 'mj-app-waived');
    expect(discoveredWaived?.SuiteNames).toEqual([]);
    expect(discoveredWaived?.SuiteWaiverReason).toBe(waiverReason);

    // Override core-mj with a superfluous waiver alongside a real suite to verify it is NOT recorded when suites ran
    const planDag: EstateDagConfig = {
      ...dag,
      Layers: dag.Layers.map((layer) =>
        layer.AppSlug === 'core-mj'
          ? { ...layer, SuiteWaiverReason: 'Should not appear when SuiteNames is non-empty' }
          : layer,
      ),
    };

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      SkipProvision: false,
      HostRoot: hostRoot,
      Dag: planDag,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const plannedCore = plan.Layers.find((l) => l.AppSlug === 'core-mj');
    const plannedWaived = plan.Layers.find((l) => l.AppSlug === 'mj-app-waived');
    expect(plannedCore?.SuiteWaiverReason).toBeUndefined();
    expect(plannedWaived?.SuiteWaiverReason).toBe(waiverReason);
    expect(plannedWaived?.Steps.some((s) => s.Kind === 'integration-tests')).toBe(false);
    expect(plannedWaived?.Steps.length).toBeGreaterThan(0);

    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      ReceiptOutPath: receiptPath,
      StepRunner: async () => ({ Status: 'passed', DurationMs: 1 }),
    });

    expect(receipt.OverallStatus).toBe('passed');
    const receiptCore = receipt.Layers.find((l) => l.AppSlug === 'core-mj');
    const receiptWaived = receipt.Layers.find((l) => l.AppSlug === 'mj-app-waived');
    expect(receiptCore?.SuiteWaiverReason).toBeUndefined();
    expect(receiptWaived?.SuiteWaiverReason).toBe(waiverReason);

    const persisted = JSON.parse(await readFile(receiptPath, 'utf8')) as {
      Layers: Array<{ AppSlug: string; SuiteWaiverReason?: string }>;
      ReceiptHash: string;
    };
    expect(persisted.Layers.find((l) => l.AppSlug === 'mj-app-waived')?.SuiteWaiverReason).toBe(waiverReason);
    expect(persisted.Layers.find((l) => l.AppSlug === 'core-mj')?.SuiteWaiverReason).toBeUndefined();
    const { ReceiptHash, ...withoutHash } = receipt;
    expect(persisted.ReceiptHash).toBe(ReceiptHash);
    expect(ReceiptHash).toBe(ComputeReceiptHash(withoutHash));
  });

  it('IT4: planner emits codegen --skipfiles --skip-commands --no-ai for both mssql and postgres (with and without migrate)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-it4-plan-'));
    tempDirs.push(dir);
    const hostRoot = join(dir, 'host-mj');
    await mkdir(hostRoot, { recursive: true });

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql', 'postgres'],
      BenchEnabled: false,
      SkipProvision: false,
      HostRoot: hostRoot,
      Dag: {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'core-mj',
            Layer: 0,
            DependsOn: [],
            SuiteNames: ['core-it'],
          },
          {
            AppSlug: 'bizapps-no-migrate',
            Layer: 1,
            DependsOn: ['core-mj'],
            Repo: 'https://github.com/MemberJunction/bizapps-no-migrate',
            SuiteNames: ['app-it'],
          },
        ],
      },
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const expectedArgs = ['codegen', '--skipfiles', '--skip-commands', '--no-ai'];
    const expectedPreview = 'mj codegen --skipfiles --skip-commands --no-ai';

    for (const layer of plan.Layers) {
      for (const dialect of ['mssql', 'postgres'] as const) {
        const codegenStep = layer.Steps.find((s) => s.Dialect === dialect && s.Kind === 'codegen');
        expect(codegenStep).toBeDefined();
        expect(codegenStep?.Args).toEqual(expectedArgs);
        expect(codegenStep?.CommandPreview).toBe(expectedPreview);
      }
    }
  });

  it('IT4: CreateDefaultEstateStepRunner isolates codegen --sql-output-dir under tmpdir, preserves caller flag, and cleans up on pass/fail', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-it4-codegen-'));
    tempDirs.push(dir);
    const repoCwd = join(dir, 'repo');
    const callerSqlDir = join(dir, 'caller-sql-out');
    await mkdir(repoCwd, { recursive: true });
    await mkdir(callerSqlDir, { recursive: true });

    const captureFile = join(dir, 'codegen-capture.json');
    const fakeCli = join(dir, 'fake-mj.mjs');
    await writeFile(
      fakeCli,
      [
        "import { writeFileSync } from 'node:fs';",
        "import path from 'node:path';",
        'const args = process.argv.slice(2);',
        'let sqlDir;',
        'for (let i = 0; i < args.length; i += 1) {',
        "  if (args[i] === '--sql-output-dir') { sqlDir = args[i + 1]; }",
        "  else if (args[i].startsWith('--sql-output-dir=')) { sqlDir = args[i].slice('--sql-output-dir='.length); }",
        '}',
        `writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ args, sqlDir }));`,
        "if (sqlDir) { writeFileSync(path.join(sqlDir, 'CodeGen_Run_test.sql'), '-- sql\\n', 'utf8'); }",
        "if (args.includes('--force-fail')) { console.error('forced codegen failure'); process.exit(2); }",
      ].join('\n'),
      'utf8',
    );

    const runner = CreateDefaultEstateStepRunner({ CliBinPath: fakeCli, Cwd: repoCwd });
    const osTmpPrefix = path.resolve(tmpdir());

    // 1. Injects temp --sql-output-dir on pass and cleans it up
    const passRes = await runner({
      StepId: 'core-mj:mssql:codegen',
      Kind: 'codegen',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: 'mj',
      Args: ['codegen', '--skipfiles', '--skip-commands', '--no-ai'],
      CommandPreview: 'mj codegen --skipfiles --skip-commands --no-ai',
      Env: {},
    });
    expect(passRes.Status).toBe('passed');
    const passCapture = JSON.parse(await readFile(captureFile, 'utf8')) as { args: string[]; sqlDir?: string };
    expect(passCapture.sqlDir).toBeDefined();
    const passSqlDir = path.resolve(passCapture.sqlDir!);
    expect(passSqlDir.startsWith(osTmpPrefix)).toBe(true);
    expect(passSqlDir.startsWith(path.resolve(repoCwd))).toBe(false);
    expect(existsSync(passSqlDir)).toBe(false);
    expect(await readdir(repoCwd)).toEqual([]);

    // 2. Cleans up injected temp --sql-output-dir even when spawned command fails
    const failRes = await runner({
      StepId: 'core-mj:mssql:codegen-fail',
      Kind: 'codegen',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: 'mj',
      Args: ['codegen', '--skipfiles', '--force-fail'],
      CommandPreview: 'mj codegen --skipfiles --force-fail',
      Env: {},
    });
    expect(failRes.Status).toBe('failed');
    expect(failRes.ExitCode).toBe(2);
    const failCapture = JSON.parse(await readFile(captureFile, 'utf8')) as { args: string[]; sqlDir?: string };
    expect(failCapture.sqlDir).toBeDefined();
    expect(path.resolve(failCapture.sqlDir!).startsWith(osTmpPrefix)).toBe(true);
    expect(existsSync(failCapture.sqlDir!)).toBe(false);

    // 3. Preserves caller-supplied --sql-output-dir (both separate and equals forms) without deleting it
    const callerSeparateRes = await runner({
      StepId: 'core-mj:mssql:codegen-caller-sep',
      Kind: 'codegen',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: 'mj',
      Args: ['codegen', '--skipfiles', '--sql-output-dir', callerSqlDir],
      CommandPreview: `mj codegen --skipfiles --sql-output-dir ${callerSqlDir}`,
      Env: {},
    });
    expect(callerSeparateRes.Status).toBe('passed');
    const sepCapture = JSON.parse(await readFile(captureFile, 'utf8')) as { args: string[]; sqlDir?: string };
    expect(sepCapture.args.filter((a) => a === '--sql-output-dir' || a.startsWith('--sql-output-dir='))).toHaveLength(1);
    expect(sepCapture.sqlDir).toBe(callerSqlDir);
    expect(existsSync(callerSqlDir)).toBe(true);
    expect(existsSync(join(callerSqlDir, 'CodeGen_Run_test.sql'))).toBe(true);

    const callerEqualsDir = join(dir, 'caller-sql-eq');
    await mkdir(callerEqualsDir, { recursive: true });
    const callerEqRes = await runner({
      StepId: 'core-mj:mssql:codegen-caller-eq',
      Kind: 'codegen',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: 'mj',
      Args: ['codegen', '--skipfiles', `--sql-output-dir=${callerEqualsDir}`],
      CommandPreview: `mj codegen --skipfiles --sql-output-dir=${callerEqualsDir}`,
      Env: {},
    });
    expect(callerEqRes.Status).toBe('passed');
    const eqCapture = JSON.parse(await readFile(captureFile, 'utf8')) as { args: string[]; sqlDir?: string };
    expect(eqCapture.args.filter((a) => a === '--sql-output-dir' || a.startsWith('--sql-output-dir='))).toHaveLength(1);
    expect(eqCapture.sqlDir).toBe(callerEqualsDir);
    expect(existsSync(callerEqualsDir)).toBe(true);
  });

  it('IT4: CreateDefaultEstateStepRunner copies sync-push --dir to tmpdir (both forms), prevents writeback to repo, handles symlinks, cleans up, and fails closed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-it4-sync-'));
    tempDirs.push(dir);
    const repoCwd = join(dir, 'repo');
    const metadataDir = join(repoCwd, 'metadata');
    const nestedDir = join(metadataDir, 'prompts', 'system');
    await mkdir(nestedDir, { recursive: true });

    const originalJson = '{"records":[{"name":"a","sync":{"lastModified":"2026-01-01"}}]}\n';
    const sourceJsonPath = join(metadataDir, 'items.json');
    const sourceNestedPath = join(nestedDir, 'template.md');
    await writeFile(sourceJsonPath, originalJson, 'utf8');
    await writeFile(sourceNestedPath, 'prompt body\n', 'utf8');
    // Relative symlink staying inside copied dir + broken symlink that must not crash copy
    await symlink('./prompts/system/template.md', join(metadataDir, 'template-link.md'));
    await symlink('./does-not-exist-target.txt', join(metadataDir, 'broken-link.txt'));

    const captureFile = join(dir, 'sync-capture.json');
    const spawnMarker = join(dir, 'spawn-marker');
    const fakeCli = join(dir, 'fake-sync-mj.mjs');
    await writeFile(
      fakeCli,
      [
        "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
        "import path from 'node:path';",
        'const args = process.argv.slice(2);',
        `writeFileSync(${JSON.stringify(spawnMarker)}, 'ran');`,
        'let targetDir;',
        'for (let i = 0; i < args.length; i += 1) {',
        "  if (args[i] === '--dir') { targetDir = args[i + 1]; }",
        "  else if (args[i].startsWith('--dir=')) { targetDir = args[i].slice('--dir='.length); }",
        '}',
        'const nestedExists = targetDir ? existsSync(path.join(targetDir, "prompts/system/template.md")) : false;',
        'const linkBody = targetDir ? readFileSync(path.join(targetDir, "template-link.md"), "utf8") : "";',
        // Simulate MetadataSync writeback (pretty-print + checksum mutation)
        'if (targetDir) {',
        '  writeFileSync(path.join(targetDir, "items.json"), JSON.stringify({ records: [{ name: "a", sync: { lastModified: "2026-12-23", checksum: "mutated" } }] }, null, 2), "utf8");',
        '}',
        `writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ args, targetDir, nestedExists, linkBody }));`,
        "if (args.includes('--force-fail')) { console.error('forced sync failure'); process.exit(3); }",
      ].join('\n'),
      'utf8',
    );

    const runner = CreateDefaultEstateStepRunner({ CliBinPath: fakeCli, Cwd: repoCwd });
    const osTmpPrefix = path.resolve(tmpdir());

    // 1. Separate form: --dir metadata
    const sepRes = await runner({
      StepId: 'core-mj:mssql:sync-push',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir', 'metadata', '--ci'],
      CommandPreview: 'mj sync push --dir metadata --ci',
      Env: {},
    });
    expect(sepRes.Status).toBe('passed');
    const sepCapture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      targetDir?: string;
      nestedExists: boolean;
      linkBody: string;
    };
    expect(sepCapture.targetDir).toBeDefined();
    expect(path.resolve(sepCapture.targetDir!).startsWith(osTmpPrefix)).toBe(true);
    expect(path.resolve(sepCapture.targetDir!).startsWith(path.resolve(repoCwd))).toBe(false);
    expect(sepCapture.nestedExists).toBe(true);
    expect(sepCapture.linkBody).toBe('prompt body\n');
    expect(existsSync(sepCapture.targetDir!)).toBe(false);
    expect(existsSync(path.dirname(sepCapture.targetDir!))).toBe(false);
    // Source file stays byte-for-byte identical
    expect(await readFile(sourceJsonPath, 'utf8')).toBe(originalJson);

    // 2. Equals form: --dir=metadata (with forced failure verifying temp cleanup)
    const eqRes = await runner({
      StepId: 'core-mj:mssql:sync-push-eq',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir=metadata', '--ci', '--force-fail'],
      CommandPreview: 'mj sync push --dir=metadata --ci --force-fail',
      Env: {},
    });
    expect(eqRes.Status).toBe('failed');
    expect(eqRes.ExitCode).toBe(3);
    const eqCapture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      args: string[];
      targetDir?: string;
      nestedExists: boolean;
    };
    expect(eqCapture.args.some((a) => a.startsWith('--dir=') && a.includes('mj-estate-sync-'))).toBe(true);
    expect(eqCapture.nestedExists).toBe(true);
    expect(existsSync(eqCapture.targetDir!)).toBe(false);
    expect(existsSync(path.dirname(eqCapture.targetDir!))).toBe(false);
    expect(await readFile(sourceJsonPath, 'utf8')).toBe(originalJson);

    // 3. Fails closed when --dir does not exist (never spawns mj)
    await rm(spawnMarker, { force: true });
    const missingRes = await runner({
      StepId: 'core-mj:mssql:sync-push-missing',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir', 'nonexistent-metadata', '--ci'],
      CommandPreview: 'mj sync push --dir nonexistent-metadata --ci',
      Env: {},
    });
    expect(missingRes.Status).toBe('failed');
    expect(missingRes.ExitCode).toBe(1);
    expect(missingRes.ErrorMessage).toContain('nonexistent-metadata');
    expect(existsSync(spawnMarker)).toBe(false);

    // 4. Fails closed when --dir points to a file instead of a directory
    const fileRes = await runner({
      StepId: 'core-mj:mssql:sync-push-file',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', `--dir=${sourceJsonPath}`, '--ci'],
      CommandPreview: `mj sync push --dir=${sourceJsonPath} --ci`,
      Env: {},
    });
    expect(fileRes.Status).toBe('failed');
    expect(fileRes.ExitCode).toBe(1);
    expect(fileRes.ErrorMessage).toContain('not a directory');
    expect(existsSync(spawnMarker)).toBe(false);

    // 5. Fails closed when --dir value is empty
    const emptyRes = await runner({
      StepId: 'core-mj:mssql:sync-push-empty',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      Dialect: 'mssql',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir='],
      CommandPreview: 'mj sync push --dir=',
      Env: {},
    });
    expect(emptyRes.Status).toBe('failed');
    expect(emptyRes.ExitCode).toBe(1);
    expect(emptyRes.ErrorMessage).toContain('empty');
    expect(existsSync(spawnMarker)).toBe(false);
  });

  it('IT4b F-2: preserves outward relative {@include} and @file: refs inside stepCwd, for external repos, and for real repo metadata/', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-it4b-f2-'));
    tempDirs.push(dir);

    // 1. Inside stepCwd: metadata/prompts/template.md references ../../sibling/included.md and ../../sibling/data.json
    const repoCwd = join(dir, 'repo');
    const promptsDir = join(repoCwd, 'metadata', 'prompts');
    const siblingDir = join(repoCwd, 'sibling');
    await mkdir(promptsDir, { recursive: true });
    await mkdir(siblingDir, { recursive: true });
    await writeFile(join(repoCwd, 'package.json'), '{"name":"test-repo"}\n', 'utf8');
    const originalInclude = 'shared include content\n';
    const originalData = '{"shared":true}\n';
    const originalTemplate = '{@include ../../sibling/included.md}\n';
    const originalMetaJson = '{"ref":"@file:../../sibling/data.json"}\n';
    await writeFile(join(siblingDir, 'included.md'), originalInclude, 'utf8');
    await writeFile(join(siblingDir, 'data.json'), originalData, 'utf8');
    await writeFile(join(promptsDir, 'template.md'), originalTemplate, 'utf8');
    await writeFile(join(promptsDir, 'items.json'), originalMetaJson, 'utf8');

    const captureFile = join(dir, 'f2-capture.json');
    const fakeCli = join(dir, 'fake-f2-mj.mjs');
    await writeFile(
      fakeCli,
      [
        "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
        "import path from 'node:path';",
        'const args = process.argv.slice(2);',
        'let targetDir;',
        'for (let i = 0; i < args.length; i += 1) {',
        "  if (args[i] === '--dir') { targetDir = args[i + 1]; }",
        "  else if (args[i].startsWith('--dir=')) { targetDir = args[i].slice('--dir='.length); }",
        '}',
        'if (args.includes("--check-real-metadata")) {',
        '  const files = [];',
        '  const walk = (d) => {',
        '    for (const e of require("node:fs").readdirSync(d, { withFileTypes: true })) {',
        '      const p = path.join(d, e.name);',
        '      if (e.isDirectory()) walk(p);',
        '      else if (e.isFile()) files.push(p);',
        '    }',
        '  };',
        '  walk(targetDir);',
        '  let total = 0; const missing = []; const uniqueFiles = new Set();',
        '  for (const f of files) {',
        '    const txt = readFileSync(f, "utf8");',
        '    for (const m of txt.matchAll(/\\{@include\\s+([^}]+?)\\s*\\}/g)) {',
        '      const target = path.resolve(path.dirname(f), m[1].trim());',
        '      if (path.relative(targetDir, target).startsWith("..")) {',
        '        total += 1;',
        '        uniqueFiles.add(path.relative(targetDir, f));',
        '        if (!existsSync(target)) missing.push({ file: f, ref: m[1].trim() });',
        '      }',
        '    }',
        '  }',
        `  writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ targetDir, total, uniqueFileCount: uniqueFiles.size, missing }));`,
        '} else {',
        '  const includePath = path.resolve(targetDir, "template.md", "..", "../../sibling/included.md");',
        '  const dataPath = path.resolve(targetDir, "items.json", "..", "../../sibling/data.json");',
        '  const includeContent = existsSync(includePath) ? readFileSync(includePath, "utf8") : null;',
        '  const dataContent = existsSync(dataPath) ? readFileSync(dataPath, "utf8") : null;',
        '  writeFileSync(path.join(targetDir, "items.json"), JSON.stringify({ mutated: true }), "utf8");',
        `  writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ targetDir, includeContent, dataContent }));`,
        '}',
      ].join('\n'),
      'utf8',
    );

    const runner = CreateDefaultEstateStepRunner({ CliBinPath: fakeCli, Cwd: repoCwd });
    const insideRes = await runner({
      StepId: 'f2-inside',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir', 'metadata/prompts', '--ci'],
      CommandPreview: 'mj sync push --dir metadata/prompts --ci',
      Env: {},
    });
    expect(insideRes.Status).toBe('passed');
    const insideCapture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      targetDir: string;
      includeContent: string | null;
      dataContent: string | null;
    };
    expect(insideCapture.includeContent).toBe(originalInclude);
    expect(insideCapture.dataContent).toBe(originalData);
    expect(existsSync(insideCapture.targetDir)).toBe(false);
    expect(await readFile(join(promptsDir, 'items.json'), 'utf8')).toBe(originalMetaJson);
    expect(await readFile(join(promptsDir, 'template.md'), 'utf8')).toBe(originalTemplate);
    expect(await readFile(join(siblingDir, 'included.md'), 'utf8')).toBe(originalInclude);
    expect(await readFile(join(siblingDir, 'data.json'), 'utf8')).toBe(originalData);

    // 2. External OpenApp --dir passed by absolute path outside stepCwd
    const externalRepo = join(dir, 'external-open-app');
    const externalPrompts = join(externalRepo, 'metadata', 'prompts');
    const externalSibling = join(externalRepo, 'sibling');
    await mkdir(externalPrompts, { recursive: true });
    await mkdir(externalSibling, { recursive: true });
    await writeFile(join(externalRepo, 'mj-app.json'), '{"name":"external-app"}\n', 'utf8');
    await writeFile(join(externalSibling, 'included.md'), 'external include\n', 'utf8');
    await writeFile(join(externalSibling, 'data.json'), '{"external":true}\n', 'utf8');
    await writeFile(join(externalPrompts, 'template.md'), '{@include ../../sibling/included.md}\n', 'utf8');
    await writeFile(join(externalPrompts, 'items.json'), '{"ref":"@file:../../sibling/data.json"}\n', 'utf8');

    const externalRes = await runner({
      StepId: 'f2-external',
      Kind: 'sync-push',
      AppSlug: 'external-app',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', `--dir=${externalPrompts}`, '--ci'],
      CommandPreview: `mj sync push --dir=${externalPrompts} --ci`,
      Env: {},
    });
    expect(externalRes.Status).toBe('passed');
    const externalCapture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      targetDir: string;
      includeContent: string | null;
      dataContent: string | null;
    };
    expect(externalCapture.includeContent).toBe('external include\n');
    expect(externalCapture.dataContent).toBe('{"external":true}\n');
    expect(existsSync(externalCapture.targetDir)).toBe(false);
    expect(await readFile(join(externalPrompts, 'items.json'), 'utf8')).toBe('{"ref":"@file:../../sibling/data.json"}\n');
    expect(await readFile(join(externalSibling, 'included.md'), 'utf8')).toBe('external include\n');

    // 3. Fails closed when --dir equals stepCwd (relDir is empty)
    const equalCwdRes = await runner({
      StepId: 'f2-equal-cwd',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir', repoCwd, '--ci'],
      CommandPreview: `mj sync push --dir ${repoCwd} --ci`,
      Env: {},
    });
    expect(equalCwdRes.Status).toBe('failed');
    expect(equalCwdRes.ExitCode).toBe(1);
    expect(equalCwdRes.ErrorMessage).toContain('equals working directory');

    // 4. Real repo metadata/ outward {@include ../../../../...} refs resolve cleanly from staged layout
    const monorepoRoot = FindMonorepoRoot(process.cwd());
    expect(monorepoRoot).toBeDefined();
    const realMetadataFakeCli = join(dir, 'fake-real-metadata.mjs');
    await writeFile(
      realMetadataFakeCli,
      [
        "import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';",
        "import path from 'node:path';",
        'const args = process.argv.slice(2);',
        'const dirIdx = args.indexOf("--dir");',
        'const targetDir = args[dirIdx + 1];',
        'const files = [];',
        'const walk = (d) => {',
        '  for (const e of readdirSync(d, { withFileTypes: true })) {',
        '    const p = path.join(d, e.name);',
        '    if (e.isDirectory()) walk(p);',
        '    else if (e.isFile()) files.push(p);',
        '  }',
        '};',
        'walk(targetDir);',
        'let total = 0; const missing = []; const uniqueFiles = new Set();',
        'for (const f of files) {',
        '  const txt = readFileSync(f, "utf8");',
        '  for (const m of txt.matchAll(/\\{@include\\s+([^}]+?)\\s*\\}/g)) {',
        '    const target = path.resolve(path.dirname(f), m[1].trim());',
        '    if (path.relative(targetDir, target).startsWith("..")) {',
        '      total += 1;',
        '      uniqueFiles.add(path.relative(targetDir, f));',
        '      if (!existsSync(target)) missing.push({ file: path.relative(targetDir, f), ref: m[1].trim() });',
        '    }',
        '  }',
        '}',
        `writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ targetDir, total, uniqueFileCount: uniqueFiles.size, missing }));`,
      ].join('\n'),
      'utf8',
    );
    const realRunner = CreateDefaultEstateStepRunner({ CliBinPath: realMetadataFakeCli, Cwd: monorepoRoot });
    const realRes = await realRunner({
      StepId: 'f2-real-metadata',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir', 'metadata', '--ci'],
      CommandPreview: 'mj sync push --dir metadata --ci',
      Env: {},
    });
    expect(realRes.Status).toBe('passed');
    const realCapture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      targetDir: string;
      total: number;
      uniqueFileCount: number;
      missing: Array<{ file: string; ref: string }>;
    };
    expect(realCapture.total).toBeGreaterThanOrEqual(21);
    expect(realCapture.uniqueFileCount).toBeGreaterThanOrEqual(6);
    expect(realCapture.missing).toEqual([]);
    expect(existsSync(realCapture.targetDir)).toBe(false);
  });

  it('IT4b F-3: prevents symlink write-through via symlinked --dir, absolute internal symlinks, and rejects escaping/dangling symlinks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-it4b-f3-'));
    tempDirs.push(dir);
    const repoCwd = join(dir, 'repo');
    const realMetadataDir = join(repoCwd, 'real-metadata');
    const nestedDir = join(realMetadataDir, 'nested');
    const linkedMetadataDir = join(repoCwd, 'metadata-link');
    const outsideDir = join(dir, 'outside-secret');
    await mkdir(nestedDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    const originalJson = '{"name":"original"}\n';
    const originalNested = 'original nested\n';
    await writeFile(join(realMetadataDir, 'items.json'), originalJson, 'utf8');
    await writeFile(join(nestedDir, 'note.md'), originalNested, 'utf8');
    await writeFile(join(outsideDir, 'secret.txt'), 'secret\n', 'utf8');
    // Symlinked --dir pointing at realMetadataDir
    await symlink(realMetadataDir, linkedMetadataDir);
    // Absolute symlink inside realMetadataDir pointing back to a file & directory inside realMetadataDir
    await symlink(join(realMetadataDir, 'items.json'), join(realMetadataDir, 'abs-items-link.json'));
    await symlink(nestedDir, join(realMetadataDir, 'abs-nested-link'));

    const captureFile = join(dir, 'f3-capture.json');
    const spawnMarker = join(dir, 'f3-spawn-marker');
    const fakeCli = join(dir, 'fake-f3-mj.mjs');
    await writeFile(
      fakeCli,
      [
        "import { lstatSync, writeFileSync } from 'node:fs';",
        "import path from 'node:path';",
        `writeFileSync(${JSON.stringify(spawnMarker)}, 'ran');`,
        'const args = process.argv.slice(2);',
        'const targetDir = args[args.indexOf("--dir") + 1];',
        'const dirIsSymlink = lstatSync(targetDir).isSymbolicLink();',
        'const absFileIsSymlink = lstatSync(path.join(targetDir, "abs-items-link.json")).isSymbolicLink();',
        'const absDirIsSymlink = lstatSync(path.join(targetDir, "abs-nested-link")).isSymbolicLink();',
        'writeFileSync(path.join(targetDir, "items.json"), "{\\"mutated\\":true}\\n", "utf8");',
        'writeFileSync(path.join(targetDir, "abs-items-link.json"), "{\\"mutated_link\\":true}\\n", "utf8");',
        'writeFileSync(path.join(targetDir, "abs-nested-link", "note.md"), "mutated nested\\n", "utf8");',
        `writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ targetDir, dirIsSymlink, absFileIsSymlink, absDirIsSymlink }));`,
      ].join('\n'),
      'utf8',
    );

    const runner = CreateDefaultEstateStepRunner({ CliBinPath: fakeCli, Cwd: repoCwd });
    const symlinkDirRes = await runner({
      StepId: 'f3-symlink-dir',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir', 'metadata-link', '--ci'],
      CommandPreview: 'mj sync push --dir metadata-link --ci',
      Env: {},
    });
    expect(symlinkDirRes.Status).toBe('passed');
    const capture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      targetDir: string;
      dirIsSymlink: boolean;
      absFileIsSymlink: boolean;
      absDirIsSymlink: boolean;
    };
    expect(capture.dirIsSymlink).toBe(false);
    expect(capture.absFileIsSymlink).toBe(false);
    expect(capture.absDirIsSymlink).toBe(false);
    expect(existsSync(capture.targetDir)).toBe(false);
    expect(await readFile(join(realMetadataDir, 'items.json'), 'utf8')).toBe(originalJson);
    expect(await readFile(join(nestedDir, 'note.md'), 'utf8')).toBe(originalNested);

    // Fails closed on symlink escaping outside HostRoot (never spawns mj)
    await rm(spawnMarker, { force: true });
    await symlink(join(outsideDir, 'secret.txt'), join(realMetadataDir, 'escape-link.txt'));
    const escapeRes = await runner({
      StepId: 'f3-escape',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir', 'real-metadata', '--ci'],
      CommandPreview: 'mj sync push --dir real-metadata --ci',
      Env: {},
    });
    expect(escapeRes.Status).toBe('failed');
    expect(escapeRes.ExitCode).toBe(1);
    expect(escapeRes.ErrorMessage).toContain('resolving outside source root');
    expect(existsSync(spawnMarker)).toBe(false);
    await rm(join(realMetadataDir, 'escape-link.txt'), { force: true });

    // Fails closed on dangling symlink escaping staged directory (never spawns mj)
    await symlink(join(outsideDir, 'missing.txt'), join(realMetadataDir, 'dangling-escape.txt'));
    const danglingRes = await runner({
      StepId: 'f3-dangling-escape',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir', 'real-metadata', '--ci'],
      CommandPreview: 'mj sync push --dir real-metadata --ci',
      Env: {},
    });
    expect(danglingRes.Status).toBe('failed');
    expect(danglingRes.ExitCode).toBe(1);
    expect(danglingRes.ErrorMessage).toContain('dangling symlink');
    expect(existsSync(spawnMarker)).toBe(false);
  });

  it('IT4b F-4: copies ancestor .mj-sync.json when --dir is nested below a sync root so parent config is present and isolated', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-it4b-f4-'));
    tempDirs.push(dir);
    const repoCwd = join(dir, 'repo');
    const metadataRoot = join(repoCwd, 'metadata');
    const agentsDir = join(metadataRoot, 'ai-agents');
    await mkdir(agentsDir, { recursive: true });

    const originalParentConfig = '{"version":"1.0.0","directoryOrder":["ai-agents"]}\n';
    const originalChildConfig = '{"entity":"MJ: AI Agents"}\n';
    const parentConfigPath = join(metadataRoot, '.mj-sync.json');
    const childConfigPath = join(agentsDir, '.mj-sync.json');
    await writeFile(parentConfigPath, originalParentConfig, 'utf8');
    await writeFile(childConfigPath, originalChildConfig, 'utf8');

    const captureFile = join(dir, 'f4-capture.json');
    const fakeCli = join(dir, 'fake-f4-mj.mjs');
    await writeFile(
      fakeCli,
      [
        "import { lstatSync, readFileSync, writeFileSync } from 'node:fs';",
        "import path from 'node:path';",
        'const args = process.argv.slice(2);',
        'const targetDir = args[args.indexOf("--dir") + 1];',
        'const stagedParentConfigPath = path.join(path.dirname(targetDir), ".mj-sync.json");',
        'const parentStat = lstatSync(stagedParentConfigPath);',
        'const parentContent = readFileSync(stagedParentConfigPath, "utf8");',
        'writeFileSync(stagedParentConfigPath, "{\\"mutated\\":true}\\n", "utf8");',
        `writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ targetDir, stagedParentConfigPath, isSymlink: parentStat.isSymbolicLink(), isFile: parentStat.isFile(), parentContent }));`,
      ].join('\n'),
      'utf8',
    );

    const runner = CreateDefaultEstateStepRunner({ CliBinPath: fakeCli, Cwd: repoCwd });
    const res = await runner({
      StepId: 'f4-parent-config',
      Kind: 'sync-push',
      AppSlug: 'core-mj',
      NoTeardown: true,
      Command: 'mj',
      Args: ['sync', 'push', '--dir', 'metadata/ai-agents', '--ci'],
      CommandPreview: 'mj sync push --dir metadata/ai-agents --ci',
      Env: {},
    });
    expect(res.Status).toBe('passed');
    const capture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      targetDir: string;
      stagedParentConfigPath: string;
      isSymlink: boolean;
      isFile: boolean;
      parentContent: string;
    };
    expect(capture.isFile).toBe(true);
    expect(capture.isSymlink).toBe(false);
    expect(capture.parentContent).toBe(originalParentConfig);
    expect(existsSync(capture.targetDir)).toBe(false);
    expect(existsSync(capture.stagedParentConfigPath)).toBe(false);
    expect(await readFile(parentConfigPath, 'utf8')).toBe(originalParentConfig);
    expect(await readFile(childConfigPath, 'utf8')).toBe(originalChildConfig);
  });

  it('emits explicit DryRun boolean covered by ReceiptHash for dry-run, live, and early-exit CLI receipts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-dryrun-flag-'));
    tempDirs.push(dir);
    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: TEST_SHA_A,
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: DEFAULT_ESTATE_DAG,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const dryReceipt = await ExecuteEstateCertPlan(plan, { DryRun: true });
    expect(dryReceipt.OverallStatus).toBe('planned');
    expect(dryReceipt.DryRun).toBe(true);
    const { ReceiptHash: dryHash, ...dryWithoutHash } = dryReceipt;
    expect(ComputeReceiptHash(dryWithoutHash)).toBe(dryHash);
    expect(ComputeReceiptHash({ ...dryWithoutHash, DryRun: false })).not.toBe(dryHash);

    const liveReceipt = await ExecuteEstateCertPlan(plan, {
      DryRun: false,
      StepRunner: async () => ({ Status: 'passed', DurationMs: 1 }),
    });
    expect(liveReceipt.OverallStatus).toBe('passed');
    expect(liveReceipt.DryRun).toBe(false);
    const { ReceiptHash: liveHash, ...liveWithoutHash } = liveReceipt;
    expect(ComputeReceiptHash(liveWithoutHash)).toBe(liveHash);

    // Early-exit verification failure paths preserve DryRun boolean on disk
    const config = await Config.load();
    class BadRefGitCmd extends TestEstateCertify {
      protected override createGitRunner(): GitRunner {
        return () => {
          throw new Error('unknown revision');
        };
      }
    }

    const dryFailReceiptPath = join(dir, 'dry-fail-receipt.json');
    const dryFailCmd = new BadRefGitCmd(
      ['--ref=does-not-exist', '--dry-run', `--receipt-out=${dryFailReceiptPath}`],
      config,
    );
    vi.spyOn(dryFailCmd, 'log').mockImplementation(() => undefined);
    vi.spyOn(dryFailCmd, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT_${code}`);
    }) as never);
    await expect(dryFailCmd.run()).rejects.toThrow('EXIT_1');
    const dryFailDisk = JSON.parse(await readFile(dryFailReceiptPath, 'utf8'));
    expect(dryFailDisk.OverallStatus).toBe('failed');
    expect(dryFailDisk.DryRun).toBe(true);

    const liveFailReceiptPath = join(dir, 'live-fail-receipt.json');
    const liveFailCmd = new BadRefGitCmd(
      ['--ref=does-not-exist', `--receipt-out=${liveFailReceiptPath}`],
      config,
    );
    vi.spyOn(liveFailCmd, 'log').mockImplementation(() => undefined);
    vi.spyOn(liveFailCmd, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT_${code}`);
    }) as never);
    await expect(liveFailCmd.run()).rejects.toThrow('EXIT_1');
    const liveFailDisk = JSON.parse(await readFile(liveFailReceiptPath, 'utf8'));
    expect(liveFailDisk.OverallStatus).toBe('failed');
    expect(liveFailDisk.DryRun).toBe(false);
  });

  it('skips missing ENOENT layer manifests during --dry-run --manifest-out while still failing on malformed JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-dryrun-manifest-'));
    tempDirs.push(dir);
    const missingManifestPath = join(dir, 'not-seeded-yet.json');
    const manifestOutPath = join(dir, 'out-world-manifest.json');
    const receiptPath = join(dir, 'dry-receipt.json');
    const stderrWriteSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    try {
      const plan = BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: TEST_SHA_A,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        Dag: {
          SchemaVersion: 1,
          Layers: [
            {
              AppSlug: 'core-mj',
              Layer: 0,
              DependsOn: [],
              SuiteNames: ['Integration Tests — Deterministic'],
              WorldManifestPath: missingManifestPath,
            },
          ],
        },
        GeneratedAt: '2026-12-22T12:00:00.000Z',
      });

      const receipt = await ExecuteEstateCertPlan(plan, {
        DryRun: true,
        ManifestOutPath: manifestOutPath,
        ReceiptOutPath: receiptPath,
      });

      expect(receipt.OverallStatus).toBe('planned');
      expect(receipt.DryRun).toBe(true);
      expect(receipt.ManifestError).toBeUndefined();
      expect(existsSync(manifestOutPath)).toBe(false);
      expect(stderrWriteSpy).toHaveBeenCalledWith(expect.stringContaining('Skipping world-manifest write'));

      // Non-ENOENT errors (e.g., malformed JSON when a manifest exists) must still fail clearly
      const malformedPath = join(dir, 'malformed-manifest.json');
      await writeFile(malformedPath, '{ not valid json', 'utf8');
      const badReceipt = await ExecuteEstateCertPlan(plan, {
        DryRun: true,
        ManifestOutPath: manifestOutPath,
        LayerManifestPaths: { 'core-mj': malformedPath },
      });
      expect(badReceipt.OverallStatus).toBe('failed');
      expect(badReceipt.DryRun).toBe(true);
      expect(badReceipt.ManifestError).toContain('Failed to parse WorldManifest JSON');
    } finally {
      stderrWriteSpy.mockRestore();
    }
  });
});
