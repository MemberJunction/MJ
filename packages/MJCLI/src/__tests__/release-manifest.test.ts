import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config } from '@oclif/core';
import { describe, it, expect, afterEach, vi } from 'vitest';
import TestEstateCertifyVerifyPublish from '../commands/test/estate-certify/verify-publish.js';
import {
  BuildEstateCertPlan,
  BuildEstateCertReceipt,
  BuildReleaseManifest,
  ComputeReceiptHash,
  ComputeReleaseManifestHash,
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
      RegressionSuiteName: repo.RegressionSuiteName,
      AiConfigurations: repo.AiConfigurations,
    })),
  };
  const plan = BuildEstateCertPlan({
    Ref: 'HEAD',
    GitSha: CORE_SHA,
    Tier: manifest.Tier,
    Dialects: manifest.Dialects,
    BenchEnabled: false,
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
          { Scope: 'suite', Item: 'Integration Tests — Deterministic', Reason: 'Split into v2', ApprovedBy: 'cadam11' },
          { Scope: 'suite', Item: 'Common IT', Reason: 'Repo held back', ApprovedBy: 'cadam11' },
        ],
      });
      expect(
        VerifyReleaseManifestCompleteness({
          Manifest: waivedManifest,
          PreviousReceipt: prevReceipt,
        }).Valid,
      ).toBe(true);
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
});
