import { Command, Flags } from '@oclif/core';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  ApplyEstateLayerOverrides,
  BuildEstateCertPlan,
  BuildEstateCertReceipt,
  BuildReleaseManifestFromPlan,
  CreateDefaultEstateStepRunner,
  DEFAULT_ESTATE_CONCURRENCY,
  DEFAULT_ESTATE_DAG,
  DiscoverOpenAppDagFromRepos,
  ExecuteEstateCertPlan,
  FULL_GIT_SHA_PATTERN,
  LoadEstateCertReceiptFile,
  LoadEstateDagConfig,
  LoadEstateLayerOverrides,
  LoadOpenAppRegistryFile,
  LoadReleaseWaiversFile,
  ParseConcurrency,
  ParseDialects,
  RedactPlanSecrets,
  SelectEstateLayersWithUpstream,
  SortEstateLayers,
  VerifyReleaseManifestCompleteness,
  WriteReleaseManifestFile,
  type EstateCertPlan,
  type EstateDagConfig,
  type EstateLayerConfig,
  type EstateLayerReceipt,
  type EstateStepRunner,
  type EstateTier,
  type OpenAppRegistry,
  type ReleaseCoverageWaiver,
  type ReleaseManifest,
} from '../../lib/estate-certify/index.js';

function resolveHostRepoDir(git: GitRunner): string {
  try {
    const topLevel = git(['rev-parse', '--show-toplevel']).trim();
    if (topLevel && existsSync(topLevel)) {
      return topLevel;
    }
  } catch {
    // Fall back to process.cwd() when git cannot resolve the repository root
  }
  return process.cwd();
}

/** Runs a git command (optionally inside `cwd`) and returns trimmed stdout (throws on failure). */
export type GitRunner = (args: readonly string[], cwd?: string) => string;

const defaultGitRunner: GitRunner = (args, cwd) =>
  execFileSync('git', [...args], { encoding: 'utf8', cwd, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Resolves a git ref to a full commit SHA via `git rev-parse --verify <ref>^{commit}`. */
export function ResolveGitCommit(ref: string, git: GitRunner = defaultGitRunner): string {
  try {
    const sha = git(['rev-parse', '--verify', `${ref}^{commit}`]).trim();
    if (!sha) {
      throw new Error(`git rev-parse returned an empty commit SHA for '${ref}'`);
    }
    return sha;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to resolve git ref '${ref}' to a commit: ${detail}`);
  }
}

/** Verifies that `--ref` resolves cleanly, and for non-dry-run matches `HEAD` with a clean working tree (including untracked files). */
export function VerifyRefAndWorkingTree(
  ref: string,
  dryRun: boolean,
  git: GitRunner = defaultGitRunner,
): { GitSha: string; CleanTree?: boolean; ErrorMessage?: string } {
  const gitSha = ResolveGitCommit(ref, git);
  const dirtyOutput = (() => {
    try {
      return git(['status', '--porcelain', '--untracked-files=all']).trim();
    } catch (error) {
      if (dryRun) {
        return '';
      }
      throw error;
    }
  })();
  const cleanTree = dirtyOutput.length === 0;
  if (dryRun) {
    return { GitSha: gitSha, CleanTree: cleanTree };
  }
  const headSha = ResolveGitCommit('HEAD', git);
  if (!FULL_GIT_SHA_PATTERN.test(headSha)) {
    return {
      GitSha: gitSha,
      CleanTree: cleanTree,
      ErrorMessage: `Host repository HEAD resolved to invalid SHA '${headSha}' (expected a 40-hex commit SHA).`,
    };
  }
  if (gitSha !== headSha) {
    return {
      GitSha: gitSha,
      CleanTree: cleanTree,
      ErrorMessage: `Ref '${ref}' resolves to ${gitSha}, which does not match HEAD (${headSha}). Check out '${ref}' before running estate certification.`,
    };
  }
  if (!cleanTree) {
    return {
      GitSha: gitSha,
      CleanTree: false,
      ErrorMessage: `Host working tree is not clean (modified or untracked files present). Commit or stash changes before running estate certification:\n${dirtyOutput}`,
    };
  }
  return { GitSha: gitSha, CleanTree: true };
}

/** Verifies exact 40-hex `HEAD` SHA, explicit `CurrentSha` equality, and clean working tree (including untracked files) for every selected layer. */
export function VerifyLayerRepositories(
  dag: EstateDagConfig,
  selectedApps: readonly string[] | undefined,
  hostGitSha: string,
  hostCleanTree: boolean,
  dryRun: boolean,
  git: GitRunner = defaultGitRunner,
): { Dag: EstateDagConfig; FailedLayerReceipts: EstateLayerReceipt[]; ErrorMessage?: string } {
  const ordered = SortEstateLayers(dag.Layers);
  const selectedSlugs = new Set(
    SelectEstateLayersWithUpstream(ordered, selectedApps).map((layer) => layer.AppSlug),
  );
  const verifiedBySlug = new Map<string, EstateLayerConfig>();
  const failedReceipts: EstateLayerReceipt[] = [];
  let firstError: string | undefined;

  for (const layer of ordered) {
    if (!selectedSlugs.has(layer.AppSlug)) {
      verifiedBySlug.set(layer.AppSlug, layer);
      continue;
    }

    if (layer.RepoDir) {
      const repoSha = ResolveGitCommit('HEAD', (args) => git(args, layer.RepoDir));
      if (!FULL_GIT_SHA_PATTERN.test(repoSha)) {
        const msg = `Layer '${layer.AppSlug}' repository '${layer.RepoDir}' HEAD resolved to invalid SHA '${repoSha}' (expected a 40-hex commit SHA).`;
        failedReceipts.push(makeFailedVerificationLayerReceipt(layer, repoSha, false));
        firstError = firstError ?? msg;
        continue;
      }
      if (layer.CurrentSha !== undefined) {
        if (!FULL_GIT_SHA_PATTERN.test(layer.CurrentSha)) {
          const msg = `Layer '${layer.AppSlug}' explicit CurrentSha '${layer.CurrentSha}' is invalid (expected a 40-hex commit SHA).`;
          failedReceipts.push(makeFailedVerificationLayerReceipt(layer, layer.CurrentSha, false));
          firstError = firstError ?? msg;
          continue;
        }
        if (layer.CurrentSha.toLowerCase() !== repoSha.toLowerCase()) {
          const msg = `Layer '${layer.AppSlug}' explicit CurrentSha '${layer.CurrentSha}' does not match repository HEAD '${repoSha}' (${layer.RepoDir}).`;
          failedReceipts.push(makeFailedVerificationLayerReceipt(layer, repoSha, false));
          firstError = firstError ?? msg;
          continue;
        }
      }
      const dirtyOutput = git(['status', '--porcelain', '--untracked-files=all'], layer.RepoDir).trim();
      const cleanTree = dirtyOutput.length === 0;
      if (!dryRun && !cleanTree) {
        const msg = `Layer '${layer.AppSlug}' working tree is not clean (${layer.RepoDir}). Commit, remove, or stash all modified and untracked files before running estate certification:\n${dirtyOutput}`;
        failedReceipts.push(makeFailedVerificationLayerReceipt(layer, repoSha, false));
        firstError = firstError ?? msg;
        verifiedBySlug.set(layer.AppSlug, { ...layer, CurrentSha: repoSha, CleanTree: false });
        continue;
      }
      verifiedBySlug.set(layer.AppSlug, { ...layer, CurrentSha: repoSha, CleanTree: cleanTree });
      continue;
    }

    // Layer has no separate RepoDir: only core-mj or layers explicitly marked HostBacked: true may inherit host HEAD/CleanTree
    const isHostBacked = layer.AppSlug === 'core-mj' || layer.HostBacked === true;
    if (!isHostBacked) {
      if (layer.CurrentSha !== undefined && !FULL_GIT_SHA_PATTERN.test(layer.CurrentSha)) {
        const msg = `Layer '${layer.AppSlug}' explicit CurrentSha '${layer.CurrentSha}' is invalid (expected a 40-hex commit SHA).`;
        failedReceipts.push(makeFailedVerificationLayerReceipt(layer, layer.CurrentSha, false));
        firstError = firstError ?? msg;
        continue;
      }
      if (!dryRun) {
        const msg = `Layer '${layer.AppSlug}' has no RepoDir and is not marked HostBacked: true, so its HEAD SHA and working tree cannot be verified. Provide RepoDir for this layer (or set HostBacked: true if it lives in the host MJ repository).`;
        failedReceipts.push(makeFailedVerificationLayerReceipt(layer, layer.CurrentSha ?? '', false));
        firstError = firstError ?? msg;
        continue;
      }
      verifiedBySlug.set(layer.AppSlug, {
        ...layer,
        CurrentSha: layer.CurrentSha ?? hostGitSha,
        CleanTree: undefined,
      });
      continue;
    }

    if (layer.CurrentSha !== undefined) {
      if (!FULL_GIT_SHA_PATTERN.test(layer.CurrentSha)) {
        const msg = `Layer '${layer.AppSlug}' explicit CurrentSha '${layer.CurrentSha}' is invalid (expected a 40-hex commit SHA).`;
        failedReceipts.push(makeFailedVerificationLayerReceipt(layer, layer.CurrentSha, hostCleanTree));
        firstError = firstError ?? msg;
        continue;
      }
      if (!dryRun && layer.CurrentSha.toLowerCase() !== hostGitSha.toLowerCase()) {
        const msg = `Layer '${layer.AppSlug}' explicit CurrentSha '${layer.CurrentSha}' does not match host HEAD '${hostGitSha}'.`;
        failedReceipts.push(makeFailedVerificationLayerReceipt(layer, hostGitSha, hostCleanTree));
        firstError = firstError ?? msg;
        continue;
      }
    }
    verifiedBySlug.set(layer.AppSlug, {
      ...layer,
      CurrentSha: layer.CurrentSha ?? hostGitSha,
      CleanTree: hostCleanTree,
    });
  }

  return {
    Dag: {
      ...dag,
      Layers: dag.Layers.map((layer) => verifiedBySlug.get(layer.AppSlug) ?? layer),
    },
    FailedLayerReceipts: failedReceipts,
    ...(firstError ? { ErrorMessage: firstError } : {}),
  };
}

function makeFailedVerificationLayerReceipt(
  layer: EstateLayerConfig,
  gitSha: string,
  cleanTree: boolean,
): EstateLayerReceipt {
  const hasChanges = layer.HasNewCommitsSincePriorEdge ?? true;
  return {
    AppSlug: layer.AppSlug,
    Layer: layer.Layer,
    GitSha: gitSha,
    CleanTree: cleanTree,
    HasNewCommitsSincePriorEdge: hasChanges,
    ReleaseAction: hasChanges ? 'release' : 'skip-release',
    TestAction: 'run-full-tests',
    Status: 'failed',
    StepResults: [],
  };
}

async function writeReceiptFile(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function hasCommitsSinceTag(
  layer: EstateLayerConfig,
  ref: string,
  git: GitRunner = defaultGitRunner,
): boolean {
  if (layer.HasNewCommitsSincePriorEdge !== undefined) {
    return layer.HasNewCommitsSincePriorEdge;
  }
  if (!layer.LastEdgeTag) {
    return true;
  }
  const targetRef = layer.RepoDir ? (layer.CurrentSha ?? 'HEAD') : ref;
  try {
    const countRaw = git(
      ['rev-list', '--count', `${layer.LastEdgeTag}..${targetRef}`],
      layer.RepoDir,
    ).trim();
    return Number.parseInt(countRaw, 10) > 0;
  } catch {
    return true;
  }
}

export default class TestEstateCertify extends Command {
  static description =
    'Plan or execute layered OpenApp estate certification (world seeding, no-teardown integration suites, tiered benchmarks, UI regression, and SHA-bound certification receipt)';

  static examples = [
    '<%= config.bin %> <%= command.id %> --ref=HEAD --tier=edge --dry-run',
    '<%= config.bin %> <%= command.id %> --ref=v6.3.0-edge.7 --tier=lts --dialects=mssql,postgres --bench --dry-run --receipt-out=./release-cert-receipt.json',
    '<%= config.bin %> <%= command.id %> --ref=HEAD --apps=core-mj,bizapps-common --manifest-out=./world-manifest.json --receipt-out=./release-cert-receipt.json --dry-run',
  ];

  static flags = {
    ref: Flags.string({
      description: 'Git ref or tag to certify',
      default: 'HEAD',
    }),
    tier: Flags.string({
      description: 'Release tier (edge => bench k=2, lts => bench k=3)',
      options: ['edge', 'lts'],
      default: 'edge',
    }),
    dialects: Flags.string({
      description: 'Comma-separated database dialects (mssql,postgres)',
      default: 'mssql,postgres',
    }),
    bench: Flags.boolean({
      description: 'Include performance benchmark steps',
      default: false,
    }),
    apps: Flags.string({
      description: 'Comma-separated subset of app slugs (upstream DAG dependencies are always retained)',
    }),
    'manifest-out': Flags.string({
      description: 'Output path for emitted world-manifest.json',
    }),
    'receipt-out': Flags.string({
      description: 'Output path for SHA-bound release-cert-receipt.json',
    }),
    'release-manifest-out': Flags.string({
      description: 'Output path for immutable SHA-bound release-manifest.json',
    }),
    'registry-file': Flags.string({
      description: 'Path to authoritative OpenApp registry JSON ({ SchemaVersion: 1, Apps: [{ AppSlug, Required? }] }) for completeness verification',
    }),
    'previous-receipt': Flags.string({
      description: 'Path to previous successful release-cert-receipt.json for coverage ratchet verification',
    }),
    'waivers-file': Flags.string({
      description: 'Path to JSON array (or { CoverageWaivers: [...] }) of explicit ReleaseCoverageWaiver entries',
    }),
    'dry-run': Flags.boolean({
      description: 'Emit the full execution plan and planned receipt without executing live steps',
      default: false,
    }),
    'dag-config': Flags.string({
      description: 'Path to an EstateDagConfig JSON file overriding the built-in core-mj DAG (required for external OpenApp/BizApp layers)',
    }),
    'repos-dir': Flags.string({
      description: 'Directory containing cloned OpenApp/BizApp repos whose mj-app.json dependencies build the topological DAG automatically',
      exclusive: ['dag-config'],
    }),
    'layer-overrides': Flags.string({
      description: 'Path to a JSON file mapping AppSlug -> Partial<EstateLayerConfig> merged onto discovered or configured layers (combinable with --repos-dir; flagged in receipt as escape hatch)',
    }),
    'skip-provision': Flags.boolean({
      description: 'Skip per-layer provisioning steps (migrate, sync-push, codegen, app-install, rls-reconcile). Explicitly recorded as ProvisioningSkipped: true in the receipt.',
      default: false,
    }),
    'isolate-dbs': Flags.boolean({
      description: 'Derive distinct DB_DATABASE / PG_DATABASE names per layer when DbDatabase is unset so parallel sibling layers run against isolated databases',
      default: false,
    }),
    concurrency: Flags.integer({
      description: 'Maximum number of independent apps executed concurrently within each topological DAG level',
      default: DEFAULT_ESTATE_CONCURRENCY,
      min: 1,
    }),
  };

  /** Overridable hook returning the git runner (defaults to `execFileSync('git', ...)`). */
  protected createGitRunner(): GitRunner {
    return defaultGitRunner;
  }

  /** Overridable hook returning the live {@link EstateStepRunner} (defaults to real `spawn` runner). */
  protected createStepRunner(): EstateStepRunner | undefined {
    return CreateDefaultEstateStepRunner();
  }

  async run(): Promise<void> {
    const { flags } = await this.parse(TestEstateCertify);
    const tier = flags.tier as EstateTier;
    const dialects = ParseDialects(flags.dialects);
    const concurrency = ParseConcurrency(flags.concurrency);
    const layerOverrides = flags['layer-overrides']
      ? await LoadEstateLayerOverrides(flags['layer-overrides'])
      : undefined;
    const usedLayerOverrides = layerOverrides !== undefined;
    const overriddenLayers = layerOverrides ? Object.keys(layerOverrides).sort() : [];
    const skipProvision = flags['skip-provision'];
    const isolateDbs = flags['isolate-dbs'];
    const rawDag = flags['dag-config']
      ? (layerOverrides
          ? ApplyEstateLayerOverrides(await LoadEstateDagConfig(flags['dag-config']), layerOverrides)
          : await LoadEstateDagConfig(flags['dag-config']))
      : flags['repos-dir']
        ? await DiscoverOpenAppDagFromRepos({
            ReposDir: flags['repos-dir'],
            LayerOverrides: layerOverrides,
            OnWarning: (msg) => this.warn(msg),
          })
        : (layerOverrides ? ApplyEstateLayerOverrides(DEFAULT_ESTATE_DAG, layerOverrides) : DEFAULT_ESTATE_DAG);
    if (rawDag.SkippedDirectories && rawDag.SkippedDirectories.length > 0) {
      this.warn(`Skipped directories during discovery: ${rawDag.SkippedDirectories.join(', ')}`);
    }
    const selectedApps = flags.apps ? flags.apps.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const dryRun = flags['dry-run'];
    const git = this.createGitRunner();

    const makeFailedPlan = (gitSha: string): EstateCertPlan =>
      this.buildFailedVerificationPlan(
        flags.ref,
        gitSha,
        tier,
        dialects,
        flags.bench,
        concurrency,
        skipProvision,
        usedLayerOverrides,
        overriddenLayers,
      );

    let verification: { GitSha: string; CleanTree?: boolean; ErrorMessage?: string };
    try {
      verification = VerifyRefAndWorkingTree(flags.ref, dryRun, git);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const failedPlan = makeFailedPlan(flags.ref);
      const failedReceipt = BuildEstateCertReceipt(failedPlan, [], 'skipped', 'failed', undefined, errorMessage, dryRun);
      if (flags['receipt-out']) {
        await writeReceiptFile(flags['receipt-out'], failedReceipt);
      }
      this.log(JSON.stringify({ Plan: RedactPlanSecrets(failedPlan), Receipt: failedReceipt }, null, 2));
      this.exit(1);
      return;
    }

    if (verification.ErrorMessage) {
      const failedPlan = makeFailedPlan(verification.GitSha);
      const failedReceipt = BuildEstateCertReceipt(failedPlan, [], 'skipped', 'failed', undefined, verification.ErrorMessage, dryRun);
      if (flags['receipt-out']) {
        await writeReceiptFile(flags['receipt-out'], failedReceipt);
      }
      this.log(JSON.stringify({ Plan: RedactPlanSecrets(failedPlan), Receipt: failedReceipt }, null, 2));
      this.exit(1);
      return;
    }

    let layerVerification: ReturnType<typeof VerifyLayerRepositories>;
    try {
      layerVerification = VerifyLayerRepositories(
        rawDag,
        selectedApps,
        verification.GitSha,
        verification.CleanTree ?? true,
        dryRun,
        git,
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const failedPlan = makeFailedPlan(verification.GitSha);
      const failedReceipt = BuildEstateCertReceipt(failedPlan, [], 'skipped', 'failed', undefined, errorMessage, dryRun);
      if (flags['receipt-out']) {
        await writeReceiptFile(flags['receipt-out'], failedReceipt);
      }
      this.log(JSON.stringify({ Plan: RedactPlanSecrets(failedPlan), Receipt: failedReceipt }, null, 2));
      this.exit(1);
      return;
    }

    if (layerVerification.ErrorMessage) {
      const failedPlan = makeFailedPlan(verification.GitSha);
      const failedReceipt = BuildEstateCertReceipt(
        failedPlan,
        layerVerification.FailedLayerReceipts,
        'skipped',
        'failed',
        undefined,
        layerVerification.ErrorMessage,
        dryRun,
      );
      if (flags['receipt-out']) {
        await writeReceiptFile(flags['receipt-out'], failedReceipt);
      }
      this.log(JSON.stringify({ Plan: RedactPlanSecrets(failedPlan), Receipt: failedReceipt }, null, 2));
      this.exit(1);
      return;
    }
    const dag = layerVerification.Dag;

    let plan: EstateCertPlan;
    try {
      plan = BuildEstateCertPlan({
        Ref: flags.ref,
        GitSha: verification.GitSha,
        Tier: tier,
        Dialects: dialects,
        BenchEnabled: flags.bench,
        Dag: dag,
        SelectedApps: selectedApps,
        Concurrency: concurrency,
        SkipProvision: skipProvision,
        IsolateLayerDatabases: isolateDbs,
        UsedLayerOverrides: usedLayerOverrides,
        OverriddenLayers: overriddenLayers,
        HasNewCommitsResolver: (layer) => hasCommitsSinceTag(layer, flags.ref, git),
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const failedPlan = makeFailedPlan(verification.GitSha);
      const failedReceipt = BuildEstateCertReceipt(failedPlan, [], 'skipped', 'failed', undefined, errorMessage, dryRun);
      if (flags['receipt-out']) {
        await writeReceiptFile(flags['receipt-out'], failedReceipt);
      }
      this.log(JSON.stringify({ Plan: RedactPlanSecrets(failedPlan), Receipt: failedReceipt }, null, 2));
      this.exit(1);
      return;
    }

    let releaseManifest: ReleaseManifest | undefined;
    const shouldBuildReleaseManifest = Boolean(
      flags['release-manifest-out'] ||
        flags['registry-file'] ||
        flags['previous-receipt'] ||
        flags['waivers-file'],
    );
    if (shouldBuildReleaseManifest) {
      let completeness: ReturnType<typeof VerifyReleaseManifestCompleteness>;
      try {
        const waivers: ReleaseCoverageWaiver[] = flags['waivers-file']
          ? await LoadReleaseWaiversFile(flags['waivers-file'])
          : [];
        const registry: OpenAppRegistry | undefined = flags['registry-file']
          ? await LoadOpenAppRegistryFile(flags['registry-file'])
          : undefined;
        const previousReceipt = flags['previous-receipt']
          ? await LoadEstateCertReceiptFile(flags['previous-receipt'])
          : undefined;
        releaseManifest = BuildReleaseManifestFromPlan(plan, {
          CoverageWaivers: waivers,
          HostRepoDir: resolveHostRepoDir(git),
        });
        completeness = VerifyReleaseManifestCompleteness({
          Manifest: releaseManifest,
          Registry: registry,
          DagLayers: dag.Layers,
          PreviousReceipt: previousReceipt,
        });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const failedReceipt = BuildEstateCertReceipt(
          plan,
          [],
          'skipped',
          'failed',
          undefined,
          errorMessage,
          dryRun,
          releaseManifest?.ManifestHash,
        );
        if (flags['receipt-out']) {
          await writeReceiptFile(flags['receipt-out'], failedReceipt);
        }
        this.log(JSON.stringify({ Plan: RedactPlanSecrets(plan), Receipt: failedReceipt }, null, 2));
        this.exit(1);
        return;
      }

      if (!completeness.Valid) {
        const errorMessage = `Release manifest completeness check failed: ${completeness.Errors.join(' | ')}`;
        const failedReceipt = BuildEstateCertReceipt(
          plan,
          [],
          'skipped',
          'failed',
          undefined,
          errorMessage,
          dryRun,
          releaseManifest.ManifestHash,
        );
        if (flags['release-manifest-out']) {
          await WriteReleaseManifestFile(flags['release-manifest-out'], releaseManifest);
        }
        if (flags['receipt-out']) {
          await writeReceiptFile(flags['receipt-out'], failedReceipt);
        }
        this.log(
          JSON.stringify(
            { Plan: RedactPlanSecrets(plan), Receipt: failedReceipt, ReleaseManifest: releaseManifest },
            null,
            2,
          ),
        );
        this.exit(1);
        return;
      }

      if (flags['release-manifest-out']) {
        await WriteReleaseManifestFile(flags['release-manifest-out'], releaseManifest);
      }
    }

    const stepRunner = dryRun ? undefined : this.createStepRunner();
    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: dryRun,
      ManifestOutPath: flags['manifest-out'],
      ReceiptOutPath: flags['receipt-out'],
      StepRunner: stepRunner,
      Concurrency: concurrency,
      ...(releaseManifest ? { ReleaseManifestHash: releaseManifest.ManifestHash } : {}),
    });

    this.log(
      JSON.stringify(
        {
          Plan: RedactPlanSecrets(plan),
          Receipt: receipt,
          ...(releaseManifest ? { ReleaseManifest: releaseManifest } : {}),
        },
        null,
        2,
      ),
    );
    if (receipt.OverallStatus === 'failed' || (!dryRun && receipt.OverallStatus !== 'passed')) {
      this.exit(1);
    }
  }

  private buildFailedVerificationPlan(
    ref: string,
    gitSha: string,
    tier: EstateTier,
    dialects: EstateCertPlan['Dialects'],
    benchEnabled: boolean,
    concurrency: number,
    skipProvision: boolean,
    usedLayerOverrides: boolean,
    overriddenLayers: string[],
  ): EstateCertPlan {
    return {
      SchemaVersion: 1,
      Ref: ref,
      GitSha: gitSha,
      Tier: tier,
      Dialects: [...dialects],
      BenchEnabled: benchEnabled,
      BenchRunsPerTier: tier === 'lts' ? 3 : 2,
      Concurrency: concurrency,
      SkipProvision: skipProvision,
      UsedLayerOverrides: usedLayerOverrides,
      OverriddenLayers: overriddenLayers,
      GeneratedAt: new Date().toISOString(),
      Layers: [],
      Levels: [],
    };
  }
}
