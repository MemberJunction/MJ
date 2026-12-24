import { mkdir, readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config } from '@oclif/core';
import { describe, it, expect, afterEach, vi } from 'vitest';
import TestEstateCertify from '../commands/test/estate-certify.js';
import TestEstateCertifyVerifyPublish from '../commands/test/estate-certify/verify-publish.js';
import {
  BuildEstateCertPlan,
  BuildEstateCertReceipt,
  BuildReleaseManifest,
  BuildReleaseManifestFromPlan,
  ComputeReceiptHash,
  ComputeReleaseManifestHash,
  ExecuteEstateCertPlan,
  VerifyPublishAgainstCertification,
  VerifyReleaseManifestCompleteness,
  VerifyReleaseManifestHash,
  WriteReleaseManifestFile,
  type EstateCertReceipt,
  type EstateDagConfig,
  type EstateLayerReceipt,
  type OpenAppRegistry,
  type ReleaseManifest,
} from '../lib/estate-certify/index.js';

const CORE_SHA = '1111111111111111111111111111111111111111';
const COMMON_SHA = '2222222222222222222222222222222222222222';
const OTHER_SHA = '3333333333333333333333333333333333333333';

function makeManifest(overrides?: Partial<Parameters<typeof BuildReleaseManifest>[0]>): ReleaseManifest {
  return BuildReleaseManifest({
    GeneratedAt: '2026-12-23T00:00:00.000Z',
    Tier: 'edge',
    Dialects: ['mssql', 'postgres'],
    AiConfigurations: ['claude-sonnet-4-6'],
    Repos: [
      {
        AppSlug: 'core-mj',
        Repo: 'MemberJunction/MJ',
        GitSha: CORE_SHA,
        PackageVersion: '6.3.0-edge.7',
        ChangedSincePriorEdge: true,
        SuiteNames: ['Integration Tests — Deterministic'],
        RegressionSuiteName: 'MJ Explorer Regression Suite',
        AiConfigurations: ['claude-sonnet-4-6'],
      },
      {
        AppSlug: 'bizapps-common',
        Repo: 'MemberJunction/mj-bizapps-common',
        GitSha: COMMON_SHA,
        PackageVersion: '2.1.0-edge.3',
        ChangedSincePriorEdge: true,
        SuiteNames: ['Common IT'],
        AiConfigurations: ['claude-sonnet-4-6'],
      },
    ],
    CoverageWaivers: [],
    ...overrides,
  });
}

function makePassedReceipt(
  manifest: ReleaseManifest,
  overrides?: {
    DryRun?: boolean;
    SkipProvision?: boolean;
    BenchEnabled?: boolean;
    ReleaseManifestHash?: string | undefined;
    OverallStatus?: EstateCertReceipt['OverallStatus'];
    LayerStatusOverrides?: Record<string, EstateLayerReceipt['Status']>;
    LayerShaOverrides?: Record<string, string>;
    DropLayers?: string[];
  },
): EstateCertReceipt {
  const dag: EstateDagConfig = {
    SchemaVersion: 1,
    Layers: manifest.Repos.map((repo, idx) => ({
      AppSlug: repo.AppSlug,
      Layer: idx === 0 ? 0 : 1,
      DependsOn: idx === 0 ? [] : [manifest.Repos[0].AppSlug],
      Repo: repo.Repo,
      ...(repo.AppSlug !== 'core-mj'
        ? { AppInstallSource: `https://github.com/${repo.Repo}.git` }
        : {}),
      CurrentSha: repo.GitSha,
      PackageVersion: repo.PackageVersion,
      SuiteNames: repo.SuiteNames,
      BenchmarkSuiteName: repo.BenchmarkSuiteName,
      RegressionSuiteName: repo.RegressionSuiteName,
      AiConfigurations: repo.AiConfigurations,
    })),
  };
  const plan = BuildEstateCertPlan({
    Ref: 'HEAD',
    GitSha: CORE_SHA,
    Tier: manifest.Tier,
    Dialects: manifest.Dialects,
    BenchEnabled: overrides?.BenchEnabled ?? manifest.Repos.some((r) => Boolean(r.BenchmarkSuiteName)),
    Dag: dag,
    GeneratedAt: '2026-12-23T00:00:00.000Z',
    SkipProvision: overrides?.SkipProvision ?? false,
  });
  const dropSet = new Set(overrides?.DropLayers ?? []);
  const layerReceipts: EstateLayerReceipt[] = plan.Layers.filter((l) => !dropSet.has(l.AppSlug)).map((layer) => ({
    AppSlug: layer.AppSlug,
    Layer: layer.Layer,
    GitSha: overrides?.LayerShaOverrides?.[layer.AppSlug] ?? layer.GitSha,
    SuiteNames: layer.SuiteNames,
    ...(layer.BenchmarkSuiteName ? { BenchmarkSuiteName: layer.BenchmarkSuiteName } : {}),
    ...(layer.RegressionSuiteName ? { RegressionSuiteName: layer.RegressionSuiteName } : {}),
    AiConfigurations: layer.AiConfigurations,
    HasNewCommitsSincePriorEdge: layer.HasNewCommitsSincePriorEdge,
    ReleaseAction: layer.ReleaseAction,
    TestAction: layer.TestAction,
    Status: overrides?.LayerStatusOverrides?.[layer.AppSlug] ?? 'passed',
    StepResults: [],
  }));
  const releaseHash =
    overrides && 'ReleaseManifestHash' in overrides
      ? overrides.ReleaseManifestHash
      : manifest.ManifestHash;
  return BuildEstateCertReceipt(
    plan,
    layerReceipts,
    'passed',
    overrides?.OverallStatus ?? 'passed',
    undefined,
    undefined,
    overrides?.DryRun ?? false,
    releaseHash,
  );
}

describe('release-manifest & verify-publish', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  describe('hash integrity & tamper detection', () => {
    it('computes deterministic SHA-256 hash independent of array/key order and rejects tampering', () => {
      const m1 = makeManifest();
      const m2 = makeManifest({
        Dialects: ['postgres', 'mssql'],
        Repos: [...m1.Repos].reverse().map((r) => ({
          ...r,
          GitSha: r.GitSha.toUpperCase(),
        })),
      });
      expect(m1.ManifestHash).toMatch(/^[0-9a-f]{64}$/);
      expect(m1.ManifestHash).toBe(m2.ManifestHash);
      expect(VerifyReleaseManifestHash(m1)).toBe(true);

      const { ManifestHash: _h, ...withoutHash } = m1;
      expect(ComputeReleaseManifestHash(withoutHash)).toBe(m1.ManifestHash);

      const tamperedTier: ReleaseManifest = { ...m1, Tier: 'lts' };
      const tamperedSha: ReleaseManifest = {
        ...m1,
        Repos: m1.Repos.map((r, i) => (i === 0 ? { ...r, GitSha: OTHER_SHA } : r)),
      };
      const tamperedVersion: ReleaseManifest = {
        ...m1,
        Repos: m1.Repos.map((r, i) => (i === 0 ? { ...r, PackageVersion: '9.9.9' } : r)),
      };
      expect(VerifyReleaseManifestHash(tamperedTier)).toBe(false);
      expect(VerifyReleaseManifestHash(tamperedSha)).toBe(false);
      expect(VerifyReleaseManifestHash(tamperedVersion)).toBe(false);
    });

    it('rejects non-40-hex GitSha, duplicate AppSlug, and incomplete waivers', () => {
      expect(() =>
        makeManifest({
          Repos: [
            {
              AppSlug: 'core-mj',
              Repo: 'MemberJunction/MJ',
              GitSha: 'abc1234',
              PackageVersion: '6.3.0-edge.7',
              ChangedSincePriorEdge: true,
              SuiteNames: ['S1'],
              AiConfigurations: [],
            },
          ],
        }),
      ).toThrow(/40-hex/);

      expect(() =>
        makeManifest({
          Repos: [
            {
              AppSlug: 'dup',
              Repo: 'MemberJunction/dup',
              GitSha: CORE_SHA,
              PackageVersion: '1.0.0',
              ChangedSincePriorEdge: true,
              SuiteNames: ['S1'],
              AiConfigurations: [],
            },
            {
              AppSlug: 'dup',
              Repo: 'MemberJunction/dup',
              GitSha: COMMON_SHA,
              PackageVersion: '1.0.0',
              ChangedSincePriorEdge: true,
              SuiteNames: ['S1'],
              AiConfigurations: [],
            },
          ],
        }),
      ).toThrow(/Duplicate AppSlug/);

      expect(() =>
        makeManifest({
          CoverageWaivers: [{ Scope: 'repo', Item: 'x', Reason: '   ', ApprovedBy: 'lead' }],
        }),
      ).toThrow(/Reason/);
    });
  });

  describe('VerifyReleaseManifestCompleteness', () => {
    it('fails closed when a required OpenApp registry repo is missing, and passes with waiver or Required: false', () => {
      const manifest = makeManifest();
      const registry: OpenAppRegistry = {
        SchemaVersion: 1,
        Apps: [
          { AppSlug: 'core-mj' },
          { AppSlug: 'bizapps-common', Required: true },
          { AppSlug: 'bizapps-missing', Required: true },
          { AppSlug: 'bizapps-optional', Required: false },
        ],
      };

      const failRes = VerifyReleaseManifestCompleteness({ Manifest: manifest, Registry: registry });
      expect(failRes.Valid).toBe(false);
      expect(failRes.Errors.some((e) => e.includes('bizapps-missing'))).toBe(true);
      expect(failRes.Errors.some((e) => e.includes('bizapps-optional'))).toBe(false);

      const waivedManifest = makeManifest({
        CoverageWaivers: [
          {
            Scope: 'repo',
            Item: 'bizapps-missing',
            Reason: 'Temporarily paused in staging',
            ApprovedBy: 'cadam11',
          },
        ],
      });
      expect(
        VerifyReleaseManifestCompleteness({ Manifest: waivedManifest, Registry: registry }).Valid,
      ).toBe(true);
    });

    it('fails closed when an mj-app.json DependsOn dependency is missing from manifest.Repos', () => {
      const manifest = makeManifest();
      const result = VerifyReleaseManifestCompleteness({
        Manifest: manifest,
        DagLayers: [
          { AppSlug: 'core-mj', DependsOn: [] },
          { AppSlug: 'bizapps-common', DependsOn: ['core-mj', 'missing-upstream'] },
        ],
      });
      expect(result.Valid).toBe(false);
      expect(result.Errors.some((e) => e.includes('missing-upstream'))).toBe(true);
    });

    it('ratchets against previous successful receipt and requires explicit waivers for dropped repo/suite/ai-config/dialect', () => {
      const fullManifest = makeManifest({
        Dialects: ['mssql', 'postgres'],
        AiConfigurations: ['claude-sonnet-4-6', 'gpt-5'],
        Repos: [
          {
            AppSlug: 'core-mj',
            Repo: 'MemberJunction/MJ',
            GitSha: CORE_SHA,
            PackageVersion: '6.3.0-edge.7',
            ChangedSincePriorEdge: true,
            SuiteNames: ['Integration Tests — Deterministic'],
            RegressionSuiteName: 'MJ Explorer Regression Suite',
            AiConfigurations: ['claude-sonnet-4-6', 'gpt-5'],
          },
          {
            AppSlug: 'bizapps-common',
            Repo: 'MemberJunction/mj-bizapps-common',
            GitSha: COMMON_SHA,
            PackageVersion: '2.1.0-edge.3',
            ChangedSincePriorEdge: true,
            SuiteNames: ['Common IT'],
            AiConfigurations: ['claude-sonnet-4-6'],
          },
        ],
      });
      const prevReceipt = makePassedReceipt(fullManifest);

      const droppedManifest = BuildReleaseManifest({
        GeneratedAt: '2026-12-23T01:00:00.000Z',
        Tier: 'edge',
        Dialects: ['mssql'],
        AiConfigurations: ['claude-sonnet-4-6'],
        Repos: [
          {
            AppSlug: 'core-mj',
            Repo: 'MemberJunction/MJ',
            GitSha: CORE_SHA,
            PackageVersion: '6.3.0-edge.7',
            ChangedSincePriorEdge: true,
            SuiteNames: ['Renamed Suite Only'],
            AiConfigurations: ['claude-sonnet-4-6'],
          },
        ],
        CoverageWaivers: [],
      });

      const failRes = VerifyReleaseManifestCompleteness({
        Manifest: droppedManifest,
        PreviousReceipt: prevReceipt,
      });
      expect(failRes.Valid).toBe(false);
      expect(failRes.Errors.some((e) => e.includes("dialect 'postgres'"))).toBe(true);
      expect(failRes.Errors.some((e) => e.includes("AI configuration 'gpt-5'"))).toBe(true);
      expect(failRes.Errors.some((e) => e.includes("repo 'bizapps-common'"))).toBe(true);
      expect(failRes.Errors.some((e) => e.includes("suite 'Integration Tests — Deterministic'"))).toBe(true);
      expect(failRes.Errors.some((e) => e.includes("regression suite 'MJ Explorer Regression Suite'"))).toBe(true);
      expect(failRes.Errors.some((e) => e.includes("suite 'Common IT'"))).toBe(true);

      const waivedManifest = BuildReleaseManifest({
        GeneratedAt: '2026-12-23T01:00:00.000Z',
        Tier: 'edge',
        Dialects: ['mssql'],
        AiConfigurations: ['claude-sonnet-4-6'],
        Repos: droppedManifest.Repos,
        CoverageWaivers: [
          { Scope: 'dialect', Item: 'postgres', Reason: 'Hotfix mssql-only', ApprovedBy: 'cadam11' },
          { Scope: 'ai-config', Item: 'gpt-5', Reason: 'Vendor deprecation', ApprovedBy: 'cadam11' },
          { Scope: 'repo', Item: 'bizapps-common', Reason: 'Held back', ApprovedBy: 'cadam11' },
          { Scope: 'suite', Item: 'core-mj/Integration Tests — Deterministic', Reason: 'Split into v2', ApprovedBy: 'cadam11' },
          { Scope: 'suite', Item: 'core-mj/MJ Explorer Regression Suite', Reason: 'Renamed suite', ApprovedBy: 'cadam11' },
          { Scope: 'suite', Item: 'bizapps-common/Common IT', Reason: 'Repo held back', ApprovedBy: 'cadam11' },
          { Scope: 'ai-config', Item: 'bizapps-common/claude-sonnet-4-6', Reason: 'Repo held back', ApprovedBy: 'cadam11' },
        ],
      });
      expect(
        VerifyReleaseManifestCompleteness({
          Manifest: waivedManifest,
          PreviousReceipt: prevReceipt,
        }).Valid,
      ).toBe(true);
    });

    it('F-2: records RegressionSuiteName and BenchmarkSuiteName on EstateLayerReceipt and fails closed when only one is dropped', async () => {
      const dag: EstateDagConfig = {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'core-mj',
            Layer: 0,
            DependsOn: [],
            Repo: 'MemberJunction/MJ',
            CurrentSha: CORE_SHA,
            PackageVersion: '6.3.0-edge.7',
            SuiteNames: ['Core IT'],
            BenchmarkSuiteName: 'Core Bench',
            RegressionSuiteName: 'MJ Explorer Regression Suite',
            AiConfigurations: ['claude-sonnet-4-6'],
          },
        ],
      };
      const plan = BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: CORE_SHA,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: true,
        Dag: dag,
        GeneratedAt: '2026-12-23T00:00:00.000Z',
      });
      const prevReceipt = await ExecuteEstateCertPlan(plan, {
        DryRun: false,
        StepRunner: async (step) => ({
          StepId: step.StepId,
          Kind: step.Kind,
          Status: 'passed',
          DurationMs: 1,
        }),
      });
      expect(prevReceipt.OverallStatus).toBe('passed');
      expect(prevReceipt.Layers[0].RegressionSuiteName).toBe('MJ Explorer Regression Suite');
      expect(prevReceipt.Layers[0].BenchmarkSuiteName).toBe('Core Bench');

      const droppedRegression = BuildReleaseManifest({
        GeneratedAt: '2026-12-23T01:00:00.000Z',
        Tier: 'edge',
        Dialects: ['mssql'],
        Repos: [
          {
            AppSlug: 'core-mj',
            Repo: 'MemberJunction/MJ',
            GitSha: CORE_SHA,
            PackageVersion: '6.3.0-edge.7',
            ChangedSincePriorEdge: true,
            SuiteNames: ['Core IT'],
            BenchmarkSuiteName: 'Core Bench',
            AiConfigurations: ['claude-sonnet-4-6'],
          },
        ],
      });
      const regFail = VerifyReleaseManifestCompleteness({
        Manifest: droppedRegression,
        PreviousReceipt: prevReceipt,
      });
      expect(regFail.Valid).toBe(false);
      expect(regFail.Errors.some((e) => e.includes('MJ Explorer Regression Suite'))).toBe(true);

      const droppedBench = BuildReleaseManifest({
        GeneratedAt: '2026-12-23T01:00:00.000Z',
        Tier: 'edge',
        Dialects: ['mssql'],
        Repos: [
          {
            AppSlug: 'core-mj',
            Repo: 'MemberJunction/MJ',
            GitSha: CORE_SHA,
            PackageVersion: '6.3.0-edge.7',
            ChangedSincePriorEdge: true,
            SuiteNames: ['Core IT'],
            RegressionSuiteName: 'MJ Explorer Regression Suite',
            AiConfigurations: ['claude-sonnet-4-6'],
          },
        ],
      });
      const benchFail = VerifyReleaseManifestCompleteness({
        Manifest: droppedBench,
        PreviousReceipt: prevReceipt,
      });
      expect(benchFail.Valid).toBe(false);
      expect(benchFail.Errors.some((e) => e.includes('Core Bench'))).toBe(true);
    });

    it('F-3: enforces per-AppSlug ratchet even when two repos share the same suite name or AI config', () => {
      const fullManifest = BuildReleaseManifest({
        GeneratedAt: '2026-12-23T00:00:00.000Z',
        Tier: 'edge',
        Dialects: ['mssql'],
        Repos: [
          {
            AppSlug: 'repo-a',
            Repo: 'MemberJunction/repo-a',
            GitSha: CORE_SHA,
            PackageVersion: '1.0.0',
            ChangedSincePriorEdge: true,
            SuiteNames: ['IT'],
            AiConfigurations: ['claude-sonnet-4-6'],
          },
          {
            AppSlug: 'repo-b',
            Repo: 'MemberJunction/repo-b',
            GitSha: COMMON_SHA,
            PackageVersion: '1.0.0',
            ChangedSincePriorEdge: true,
            SuiteNames: ['IT'],
            AiConfigurations: ['claude-sonnet-4-6'],
          },
        ],
      });
      const prevReceipt = makePassedReceipt(fullManifest);

      const droppedFromA = BuildReleaseManifest({
        GeneratedAt: '2026-12-23T01:00:00.000Z',
        Tier: 'edge',
        Dialects: ['mssql'],
        Repos: [
          {
            AppSlug: 'repo-a',
            Repo: 'MemberJunction/repo-a',
            GitSha: CORE_SHA,
            PackageVersion: '1.0.0',
            ChangedSincePriorEdge: true,
            SuiteNames: ['Other IT'],
            AiConfigurations: [],
          },
          {
            AppSlug: 'repo-b',
            Repo: 'MemberJunction/repo-b',
            GitSha: COMMON_SHA,
            PackageVersion: '1.0.0',
            ChangedSincePriorEdge: true,
            SuiteNames: ['IT'],
            AiConfigurations: ['claude-sonnet-4-6'],
          },
        ],
      });
      const failRes = VerifyReleaseManifestCompleteness({
        Manifest: droppedFromA,
        PreviousReceipt: prevReceipt,
      });
      expect(failRes.Valid).toBe(false);
      expect(failRes.Errors.some((e) => e.includes("suite 'IT' for repo 'repo-a'"))).toBe(true);
      expect(failRes.Errors.some((e) => e.includes("AI configuration 'claude-sonnet-4-6' for repo 'repo-a'"))).toBe(true);

      // Waiving repo-a/IT does NOT waive repo-b/IT
      const waivedAOnly = BuildReleaseManifest({
        GeneratedAt: '2026-12-23T01:00:00.000Z',
        Tier: 'edge',
        Dialects: ['mssql'],
        Repos: [
          { ...droppedFromA.Repos[0] },
          { ...droppedFromA.Repos[1], SuiteNames: ['Other B'], AiConfigurations: [] },
        ],
        CoverageWaivers: [
          { Scope: 'suite', Item: 'repo-a/IT', Reason: 'Replaced in repo-a', ApprovedBy: 'cadam11' },
          { Scope: 'ai-config', Item: 'repo-a/claude-sonnet-4-6', Reason: 'Not used in repo-a', ApprovedBy: 'cadam11' },
        ],
      });
      const partialFail = VerifyReleaseManifestCompleteness({
        Manifest: waivedAOnly,
        PreviousReceipt: prevReceipt,
      });
      expect(partialFail.Valid).toBe(false);
      expect(partialFail.Errors.some((e) => e.includes("repo 'repo-a'"))).toBe(false);
      expect(partialFail.Errors.some((e) => e.includes("suite 'IT' for repo 'repo-b'"))).toBe(true);
      expect(partialFail.Errors.some((e) => e.includes("AI configuration 'claude-sonnet-4-6' for repo 'repo-b'"))).toBe(true);
    });

    it('rejects tampered or non-passed previous receipt', () => {
      const manifest = makeManifest();
      const failedPrev = makePassedReceipt(manifest, { OverallStatus: 'failed' });
      expect(
        VerifyReleaseManifestCompleteness({ Manifest: manifest, PreviousReceipt: failedPrev }).Valid,
      ).toBe(false);

      const tamperedPrev: EstateCertReceipt = { ...makePassedReceipt(manifest), Tier: 'lts' };
      expect(
        VerifyReleaseManifestCompleteness({ Manifest: manifest, PreviousReceipt: tamperedPrev }).Valid,
      ).toBe(false);
    });
  });

  describe('receipt binding & VerifyPublishAgainstCertification', () => {
    it('binds ReleaseManifestHash inside ReceiptHash and passes valid publish targets', () => {
      const manifest = makeManifest();
      const receipt = makePassedReceipt(manifest);
      expect(receipt.ReleaseManifestHash).toBe(manifest.ManifestHash);

      const { ReceiptHash: recorded, ...withoutHash } = receipt;
      expect(ComputeReceiptHash(withoutHash)).toBe(recorded);
      expect(ComputeReleaseManifestHash).toBeDefined();
      expect(ComputeReceiptHash({ ...withoutHash, ReleaseManifestHash: '0'.repeat(64) })).not.toBe(recorded);

      const result = VerifyPublishAgainstCertification({
        Manifest: manifest,
        Receipt: receipt,
        Targets: [
          { AppSlug: 'core-mj', GitSha: CORE_SHA, Version: '6.3.0-edge.7' },
          { AppSlug: 'bizapps-common', GitSha: COMMON_SHA.toUpperCase(), Version: '2.1.0-edge.3' },
        ],
      });
      expect(result.Valid).toBe(true);
      expect(result.Errors).toEqual([]);
    });

    it('blocks publish on SHA mismatch, version mismatch, dry-run receipt, skipped provisioning, mismatched ReleaseManifestHash, and tampered manifest', () => {
      const manifest = makeManifest();
      const receipt = makePassedReceipt(manifest);
      const validTargets = [
        { AppSlug: 'core-mj', GitSha: CORE_SHA, Version: '6.3.0-edge.7' },
        { AppSlug: 'bizapps-common', GitSha: COMMON_SHA, Version: '2.1.0-edge.3' },
      ];

      // SHA mismatch
      const shaFail = VerifyPublishAgainstCertification({
        Manifest: manifest,
        Receipt: receipt,
        Targets: [{ AppSlug: 'core-mj', GitSha: OTHER_SHA, Version: '6.3.0-edge.7' }],
      });
      expect(shaFail.Valid).toBe(false);
      expect(shaFail.Errors.some((e) => e.includes('GitSha'))).toBe(true);

      // Version mismatch
      const verFail = VerifyPublishAgainstCertification({
        Manifest: manifest,
        Receipt: receipt,
        Targets: [{ AppSlug: 'core-mj', GitSha: CORE_SHA, Version: '6.3.0-edge.8' }],
      });
      expect(verFail.Valid).toBe(false);
      expect(verFail.Errors.some((e) => e.includes('Version'))).toBe(true);

      // Dry-run receipt
      const dryReceipt = makePassedReceipt(manifest, { DryRun: true });
      const dryFail = VerifyPublishAgainstCertification({
        Manifest: manifest,
        Receipt: dryReceipt,
        Targets: validTargets,
      });
      expect(dryFail.Valid).toBe(false);
      expect(dryFail.Errors.some((e) => e.includes('DryRun'))).toBe(true);

      // Provisioning skipped receipt
      const skipReceipt = makePassedReceipt(manifest, { SkipProvision: true });
      const skipFail = VerifyPublishAgainstCertification({
        Manifest: manifest,
        Receipt: skipReceipt,
        Targets: validTargets,
      });
      expect(skipFail.Valid).toBe(false);
      expect(skipFail.Errors.some((e) => e.includes('ProvisioningSkipped'))).toBe(true);

      // Mismatched ReleaseManifestHash
      const wrongHashReceipt = makePassedReceipt(manifest, {
        ReleaseManifestHash: 'f'.repeat(64),
      });
      const hashFail = VerifyPublishAgainstCertification({
        Manifest: manifest,
        Receipt: wrongHashReceipt,
        Targets: validTargets,
      });
      expect(hashFail.Valid).toBe(false);
      expect(hashFail.Errors.some((e) => e.includes('ReleaseManifestHash'))).toBe(true);

      // Tampered manifest
      const tamperedManifest: ReleaseManifest = { ...manifest, Tier: 'lts' };
      const tamperFail = VerifyPublishAgainstCertification({
        Manifest: tamperedManifest,
        Receipt: receipt,
        Targets: validTargets,
      });
      expect(tamperFail.Valid).toBe(false);
      expect(tamperFail.Errors.some((e) => e.includes('tampered'))).toBe(true);

      // Missing repo in receipt (no waiver)
      const missingRepoReceipt = makePassedReceipt(manifest, { DropLayers: ['bizapps-common'] });
      const missingRepoFail = VerifyPublishAgainstCertification({
        Manifest: manifest,
        Receipt: missingRepoReceipt,
        Targets: validTargets,
      });
      expect(missingRepoFail.Valid).toBe(false);
      expect(missingRepoFail.Errors.some((e) => e.includes('bizapps-common'))).toBe(true);

      // Unknown target
      const unknownTargetFail = VerifyPublishAgainstCertification({
        Manifest: manifest,
        Receipt: receipt,
        Targets: [{ AppSlug: 'unlisted-app', GitSha: OTHER_SHA, Version: '1.0.0' }],
      });
      expect(unknownTargetFail.Valid).toBe(false);
      expect(unknownTargetFail.Errors.some((e) => e.includes('unlisted-app'))).toBe(true);
    });
  });

  describe('mj test estate-certify verify-publish command', () => {
    it('exits 0 on valid certification and exits 1 on mismatch', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'mj-verify-publish-'));
      tempDirs.push(dir);
      const manifestPath = join(dir, 'release-manifest.json');
      const receiptPath = join(dir, 'release-cert-receipt.json');
      const goodTargetsPath = join(dir, 'good-targets.json');
      const badTargetsPath = join(dir, 'bad-targets.json');

      const manifest = makeManifest();
      const receipt = makePassedReceipt(manifest);
      await WriteReleaseManifestFile(manifestPath, manifest);
      await writeFile(receiptPath, JSON.stringify(receipt, null, 2), 'utf8');
      await writeFile(
        goodTargetsPath,
        JSON.stringify([{ AppSlug: 'core-mj', GitSha: CORE_SHA, Version: '6.3.0-edge.7' }]),
        'utf8',
      );
      await writeFile(
        badTargetsPath,
        JSON.stringify([{ AppSlug: 'core-mj', GitSha: OTHER_SHA, Version: '6.3.0-edge.7' }]),
        'utf8',
      );

      const config = new Config({ root: process.cwd() });
      vi.spyOn(config, 'runHook').mockResolvedValue({ successes: [], failures: [] });

      const goodLogs: string[] = [];
      const goodCmd = new TestEstateCertifyVerifyPublish(
        ['--manifest', manifestPath, '--receipt', receiptPath, '--targets', goodTargetsPath],
        config,
      );
      vi.spyOn(goodCmd, 'log').mockImplementation((msg) => {
        goodLogs.push(String(msg ?? ''));
      });
      const goodExitSpy = vi.spyOn(goodCmd, 'exit').mockImplementation(() => {
        throw new Error('UNEXPECTED_EXIT');
      });
      await goodCmd.run();
      expect(goodExitSpy).not.toHaveBeenCalled();
      expect(JSON.parse(goodLogs.join('')).Valid).toBe(true);

      const badLogs: string[] = [];
      const badCmd = new TestEstateCertifyVerifyPublish(
        ['--manifest', manifestPath, '--receipt', receiptPath, '--targets', badTargetsPath],
        config,
      );
      vi.spyOn(badCmd, 'log').mockImplementation((msg) => {
        badLogs.push(String(msg ?? ''));
      });
      const badExitSpy = vi.spyOn(badCmd, 'exit').mockImplementation((code) => {
        throw new Error(`EXIT:${String(code)}`);
      });
      await expect(badCmd.run()).rejects.toThrow('EXIT:1');
      expect(badExitSpy).toHaveBeenCalledWith(1);
      expect(JSON.parse(badLogs.join('')).Valid).toBe(false);
    });
  });

  describe('F-1: mj test estate-certify completeness failure exit handling', () => {
    it('preserves real completeness error in persisted receipt and logs exactly one JSON document', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'mj-estate-completeness-'));
      tempDirs.push(dir);
      const registryPath = join(dir, 'registry.json');
      const receiptPath = join(dir, 'receipt.json');
      const manifestPath = join(dir, 'release-manifest.json');

      await writeFile(
        registryPath,
        JSON.stringify({
          SchemaVersion: 1,
          Apps: [
            { AppSlug: 'core-mj', Required: true },
            { AppSlug: 'bizapps-missing', Required: true },
          ],
        }),
        'utf8',
      );

      const config = new Config({ root: process.cwd() });
      vi.spyOn(config, 'runHook').mockResolvedValue({ successes: [], failures: [] });

      class StubEstateCertify extends TestEstateCertify {
        protected override createGitRunner() {
          return (args: readonly string[]) => {
            if (args[0] === 'rev-parse') return CORE_SHA;
            if (args[0] === 'status') return '';
            return '';
          };
        }
      }

      const logs: string[] = [];
      const cmd = new StubEstateCertify(
        [
          '--dry-run',
          '--registry-file',
          registryPath,
          '--receipt-out',
          receiptPath,
          '--release-manifest-out',
          manifestPath,
        ],
        config,
      );
      vi.spyOn(cmd, 'log').mockImplementation((msg) => {
        logs.push(String(msg ?? ''));
      });
      const exitSpy = vi.spyOn(cmd, 'exit').mockImplementation((code) => {
        throw Object.assign(new Error(`EEXIT: ${String(code)}`), { oclif: { exit: code } });
      });

      await expect(cmd.run()).rejects.toThrow('EEXIT: 1');
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(logs).toHaveLength(1);
      const loggedPayload = JSON.parse(logs[0]) as { Receipt: EstateCertReceipt };
      expect(loggedPayload.Receipt.OverallStatus).toBe('failed');
      expect(loggedPayload.Receipt.VerificationError).toContain('bizapps-missing');
      expect(loggedPayload.Receipt.VerificationError).not.toContain('EEXIT');

      const persisted = JSON.parse(await readFile(receiptPath, 'utf8')) as EstateCertReceipt;
      expect(persisted.OverallStatus).toBe('failed');
      expect(persisted.VerificationError).toContain('bizapps-missing');
      expect(persisted.VerificationError).not.toContain('EEXIT');
    });
  });

  describe('F-10: BuildReleaseManifestFromPlan PackageVersion resolution', () => {
    it('resolves PackageVersion from mj-app.json, package.json, and host-backed core-mj packages/MJCore/package.json', async () => {
      const rootDir = await mkdtemp(join(tmpdir(), 'mj-release-ver-'));
      tempDirs.push(rootDir);
      const hostDir = join(rootDir, 'mj-host');
      const appWithManifestDir = join(rootDir, 'app-manifest');
      const appWithPkgDir = join(rootDir, 'app-pkg');
      await mkdir(join(hostDir, 'packages', 'MJCore'), { recursive: true });
      await mkdir(appWithManifestDir, { recursive: true });
      await mkdir(appWithPkgDir, { recursive: true });

      await writeFile(join(hostDir, 'package.json'), JSON.stringify({ name: 'memberjunction-workspace', version: '1.0.10' }), 'utf8');
      await writeFile(join(hostDir, 'packages', 'MJCore', 'package.json'), JSON.stringify({ name: '@memberjunction/core', version: '6.3.0-edge.7' }), 'utf8');
      await writeFile(join(appWithManifestDir, 'mj-app.json'), JSON.stringify({ name: 'app-manifest', version: '2.4.1' }), 'utf8');
      await writeFile(join(appWithManifestDir, 'package.json'), JSON.stringify({ name: '@org/app-manifest', version: '9.9.9' }), 'utf8');
      await writeFile(join(appWithPkgDir, 'package.json'), JSON.stringify({ name: '@org/app-pkg', version: '3.0.0-beta.2' }), 'utf8');

      const dag: EstateDagConfig = {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'core-mj',
            Layer: 0,
            DependsOn: [],
            Repo: 'MemberJunction/MJ',
            CurrentSha: CORE_SHA,
            SuiteNames: ['Core IT'],
          },
          {
            AppSlug: 'app-manifest',
            Layer: 1,
            DependsOn: ['core-mj'],
            Repo: 'MemberJunction/app-manifest',
            RepoDir: appWithManifestDir,
            AppInstallSource: 'https://github.com/MemberJunction/app-manifest.git',
            CurrentSha: COMMON_SHA,
            SuiteNames: ['Manifest IT'],
          },
          {
            AppSlug: 'app-pkg',
            Layer: 1,
            DependsOn: ['core-mj'],
            Repo: 'MemberJunction/app-pkg',
            RepoDir: appWithPkgDir,
            AppInstallSource: 'https://github.com/MemberJunction/app-pkg.git',
            CurrentSha: OTHER_SHA,
            SuiteNames: ['Pkg IT'],
          },
        ],
      };

      const plan = BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: CORE_SHA,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        Dag: dag,
        GeneratedAt: '2026-12-23T00:00:00.000Z',
      });

      const manifest = BuildReleaseManifestFromPlan(plan, { HostRepoDir: hostDir });
      const bySlug = new Map(manifest.Repos.map((r) => [r.AppSlug, r.PackageVersion]));
      expect(bySlug.get('core-mj')).toBe('6.3.0-edge.7');
      expect(bySlug.get('app-manifest')).toBe('2.4.1');
      expect(bySlug.get('app-pkg')).toBe('3.0.0-beta.2');
    });

    it('fails clearly instead of inventing 0.0.0-unversioned when PackageVersion cannot be resolved', async () => {
      const emptyDir = await mkdtemp(join(tmpdir(), 'mj-release-nover-'));
      tempDirs.push(emptyDir);

      const dag: EstateDagConfig = {
        SchemaVersion: 1,
        Layers: [
          {
            AppSlug: 'core-mj',
            Layer: 0,
            DependsOn: [],
            Repo: 'MemberJunction/MJ',
            RepoDir: emptyDir,
            CurrentSha: CORE_SHA,
            SuiteNames: ['Core IT'],
          },
        ],
      };

      const plan = BuildEstateCertPlan({
        Ref: 'HEAD',
        GitSha: CORE_SHA,
        Tier: 'edge',
        Dialects: ['mssql'],
        BenchEnabled: false,
        Dag: dag,
        GeneratedAt: '2026-12-23T00:00:00.000Z',
      });

      expect(() => BuildReleaseManifestFromPlan(plan)).toThrow(/Unable to resolve PackageVersion for layer 'core-mj'/);
    });
  });
});
