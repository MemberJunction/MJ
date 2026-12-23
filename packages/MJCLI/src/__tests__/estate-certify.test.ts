import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BuildBenchConfig,
  BuildEstateCertPlan,
  BuildEstateCertReceipt,
  ComputeReceiptHash,
  ExecuteEstateCertPlan,
  ParseDialects,
  SortEstateLayers,
  type EstateDagConfig,
} from '../lib/estate-certify/index.js';
import TestEstateCertify from '../commands/test/estate-certify.js';

const MULTI_LAYER_DAG: EstateDagConfig = {
  SchemaVersion: 1,
  Layers: [
    { AppSlug: 'bizapps-orders', Layer: 2, DependsOn: ['bizapps-common'], HasNewCommitsSincePriorEdge: true },
    { AppSlug: 'bizapps-common', Layer: 1, DependsOn: ['core-mj'], HasNewCommitsSincePriorEdge: false },
    { AppSlug: 'core-mj', Layer: 0, DependsOn: [], HasNewCommitsSincePriorEdge: true },
    { AppSlug: 'bizapps-billing', Layer: 2, DependsOn: ['bizapps-common'], HasNewCommitsSincePriorEdge: false },
  ],
};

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

  it('enforces the unchanged-app canary rule (skip-release, run-full-tests) and preserves upstream deps', () => {
    const plan = BuildEstateCertPlan({
      Ref: 'v6.3.0-edge.7',
      GitSha: 'deadbeef',
      Tier: 'lts',
      Dialects: ParseDialects('mssql,postgres'),
      BenchEnabled: true,
      Dag: MULTI_LAYER_DAG,
      SelectedApps: ['bizapps-orders'],
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    expect(plan.Layers.map((l) => l.AppSlug)).toEqual(['core-mj', 'bizapps-common', 'bizapps-orders']);
    const common = plan.Layers.find((l) => l.AppSlug === 'bizapps-common');
    expect(common?.ReleaseAction).toBe('skip-release');
    expect(common?.TestAction).toBe('run-full-tests');
    expect(common?.NoTeardown).toBe(true);
    expect(common?.BenchConfig).toEqual({ Enabled: true, RunsPerTier: 3 });

    const orders = plan.Layers.find((l) => l.AppSlug === 'bizapps-orders');
    expect(orders?.ReleaseAction).toBe('release');
    expect(orders?.TestAction).toBe('run-full-tests');
    expect(orders?.Steps.some((s) => s.Dialect === 'mssql' && s.Kind === 'benchmark')).toBe(true);
    expect(orders?.Steps.some((s) => s.Dialect === 'postgres' && s.Kind === 'integration-tests')).toBe(true);
    expect(orders?.Steps.some((s) => s.Kind === 'ui-regression')).toBe(true);
  });

  it('maps edge vs lts tier bench config (k=2 vs k=3) and validates dialects', () => {
    expect(BuildBenchConfig('edge', true)).toEqual({ Enabled: true, RunsPerTier: 2 });
    expect(BuildBenchConfig('lts', true)).toEqual({ Enabled: true, RunsPerTier: 3 });
    expect(ParseDialects('mssql')).toEqual(['mssql']);
    expect(ParseDialects('mssql, postgres, mssql')).toEqual(['mssql', 'postgres']);
    expect(() => ParseDialects('oracle')).toThrow(/Unsupported dialect/);
  });

  it('produces deterministic SHA-256 receipt hashes and writes manifest + receipt in dry-run mode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-'));
    tempDirs.push(dir);
    const manifestPath = join(dir, 'world-manifest.json');
    const receiptPath = join(dir, 'release-cert-receipt.json');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
      Dag: MULTI_LAYER_DAG,
      GeneratedAt: '2026-12-22T12:00:00.000Z',
    });

    const r1 = await ExecuteEstateCertPlan(plan, { DryRun: true, ManifestOutPath: manifestPath, ReceiptOutPath: receiptPath });
    const r2 = await ExecuteEstateCertPlan(plan, { DryRun: true });
    expect(r1.OverallStatus).toBe('planned');
    expect(r1.ReceiptHash).toBe(r2.ReceiptHash);
    expect(r1.ReceiptHash).toMatch(/^[a-f0-9]{64}$/);

    const { ReceiptHash: _h, ...withoutHash } = r1;
    expect(ComputeReceiptHash(withoutHash)).toBe(r1.ReceiptHash);

    const diskManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const diskReceipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(diskManifest.Layers).toHaveLength(4);
    expect(diskReceipt.ReceiptHash).toBe(r1.ReceiptHash);
  });

  it('writes a failed receipt even when a step fails mid-run and skips downstream steps', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mj-estate-cert-fail-'));
    tempDirs.push(dir);
    const receiptPath = join(dir, 'release-cert-receipt.json');

    const plan = BuildEstateCertPlan({
      Ref: 'HEAD',
      GitSha: 'abc123',
      Tier: 'edge',
      Dialects: ['mssql'],
      BenchEnabled: false,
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
    expect(executed).toEqual(['core-mj:mssql:world-seed', 'core-mj:mssql:integration-tests']);
    expect(receipt.Layers[1].StepResults.every((s) => s.Status === 'skipped')).toBe(true);

    const diskReceipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(diskReceipt.OverallStatus).toBe('failed');
    expect(diskReceipt.ReceiptHash).toBe(BuildEstateCertReceipt(plan, receipt.Layers, receipt.UiRegressionStatus, 'failed').ReceiptHash);
  });
});
