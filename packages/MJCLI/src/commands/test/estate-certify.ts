import { Command, Flags } from '@oclif/core';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  BuildEstateCertPlan,
  BuildEstateCertReceipt,
  CreateDefaultEstateStepRunner,
  DEFAULT_ESTATE_CONCURRENCY,
  DEFAULT_ESTATE_DAG,
  DiscoverOpenAppDagFromRepos,
  ExecuteEstateCertPlan,
  LoadEstateDagConfig,
  LoadEstateLayerOverrides,
  ParseConcurrency,
  ParseDialects,
  RedactPlanSecrets,
  type EstateCertPlan,
  type EstateDagConfig,
  type EstateLayerConfig,
  type EstateStepRunner,
  type EstateTier,
} from '../../lib/estate-certify/index.js';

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

/** Verifies that `--ref` resolves cleanly, and for non-dry-run matches `HEAD` with a clean tracked tree. */
export function VerifyRefAndWorkingTree(
  ref: string,
  dryRun: boolean,
  git: GitRunner = defaultGitRunner,
): { GitSha: string; ErrorMessage?: string } {
  const gitSha = ResolveGitCommit(ref, git);
  if (dryRun) {
    return { GitSha: gitSha };
  }
  const headSha = ResolveGitCommit('HEAD', git);
  if (gitSha !== headSha) {
    return {
      GitSha: gitSha,
      ErrorMessage: `Ref '${ref}' resolves to ${gitSha}, which does not match HEAD (${headSha}). Check out '${ref}' before running estate certification.`,
    };
  }
  const dirtyOutput = git(['status', '--porcelain', '--untracked-files=no']).trim();
  if (dirtyOutput.length > 0) {
    return {
      GitSha: gitSha,
      ErrorMessage: `Tracked working tree is not clean. Commit or stash changes before running estate certification:\n${dirtyOutput}`,
    };
  }
  return { GitSha: gitSha };
}

async function writeReceiptFile(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function resolveLayerCurrentShas(
  dag: EstateDagConfig,
  git: GitRunner,
): EstateDagConfig {
  return {
    ...dag,
    Layers: dag.Layers.map((layer) => {
      if (layer.CurrentSha || !layer.RepoDir) {
        return layer;
      }
      const repoSha = ResolveGitCommit('HEAD', (args) => git(args, layer.RepoDir));
      return { ...layer, CurrentSha: repoSha };
    }),
  };
}

function applyLayerOverrides(
  dag: EstateDagConfig,
  overrides: Readonly<Record<string, Partial<EstateLayerConfig>>>,
): EstateDagConfig {
  return {
    ...dag,
    Layers: dag.Layers.map((layer) => {
      const override = overrides[layer.AppSlug];
      if (!override) {
        return layer;
      }
      return { ...layer, ...override, AppSlug: layer.AppSlug };
    }),
  };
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
      description: 'Path to a JSON file mapping AppSlug -> Partial<EstateLayerConfig> merged onto discovered or configured layers (combinable with --repos-dir)',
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
    const rawDag = flags['dag-config']
      ? (layerOverrides
          ? applyLayerOverrides(await LoadEstateDagConfig(flags['dag-config']), layerOverrides)
          : await LoadEstateDagConfig(flags['dag-config']))
      : flags['repos-dir']
        ? await DiscoverOpenAppDagFromRepos({ ReposDir: flags['repos-dir'], LayerOverrides: layerOverrides })
        : (layerOverrides ? applyLayerOverrides(DEFAULT_ESTATE_DAG, layerOverrides) : DEFAULT_ESTATE_DAG);
    const selectedApps = flags.apps ? flags.apps.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const dryRun = flags['dry-run'];
    const git = this.createGitRunner();

    let verification: { GitSha: string; ErrorMessage?: string };
    try {
      verification = VerifyRefAndWorkingTree(flags.ref, dryRun, git);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const failedPlan = this.buildFailedVerificationPlan(flags.ref, flags.ref, tier, dialects, flags.bench, concurrency);
      const failedReceipt = BuildEstateCertReceipt(failedPlan, [], 'skipped', 'failed', undefined, errorMessage);
      if (flags['receipt-out']) {
        await writeReceiptFile(flags['receipt-out'], failedReceipt);
      }
      this.log(JSON.stringify({ Plan: RedactPlanSecrets(failedPlan), Receipt: failedReceipt }, null, 2));
      this.exit(1);
      return;
    }

    if (verification.ErrorMessage) {
      const failedPlan = this.buildFailedVerificationPlan(flags.ref, verification.GitSha, tier, dialects, flags.bench, concurrency);
      const failedReceipt = BuildEstateCertReceipt(failedPlan, [], 'skipped', 'failed', undefined, verification.ErrorMessage);
      if (flags['receipt-out']) {
        await writeReceiptFile(flags['receipt-out'], failedReceipt);
      }
      this.log(JSON.stringify({ Plan: RedactPlanSecrets(failedPlan), Receipt: failedReceipt }, null, 2));
      this.exit(1);
      return;
    }

    let dag: EstateDagConfig;
    try {
      dag = resolveLayerCurrentShas(rawDag, git);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const failedPlan = this.buildFailedVerificationPlan(flags.ref, verification.GitSha, tier, dialects, flags.bench, concurrency);
      const failedReceipt = BuildEstateCertReceipt(failedPlan, [], 'skipped', 'failed', undefined, errorMessage);
      if (flags['receipt-out']) {
        await writeReceiptFile(flags['receipt-out'], failedReceipt);
      }
      this.log(JSON.stringify({ Plan: RedactPlanSecrets(failedPlan), Receipt: failedReceipt }, null, 2));
      this.exit(1);
      return;
    }

    const plan = BuildEstateCertPlan({
      Ref: flags.ref,
      GitSha: verification.GitSha,
      Tier: tier,
      Dialects: dialects,
      BenchEnabled: flags.bench,
      Dag: dag,
      SelectedApps: selectedApps,
      Concurrency: concurrency,
      HasNewCommitsResolver: (layer) => hasCommitsSinceTag(layer, flags.ref, git),
    });

    const stepRunner = dryRun ? undefined : this.createStepRunner();
    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: dryRun,
      ManifestOutPath: flags['manifest-out'],
      ReceiptOutPath: flags['receipt-out'],
      StepRunner: stepRunner,
      Concurrency: concurrency,
    });

    this.log(JSON.stringify({ Plan: RedactPlanSecrets(plan), Receipt: receipt }, null, 2));
    if (!dryRun && receipt.OverallStatus !== 'passed') {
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
      GeneratedAt: new Date().toISOString(),
      Layers: [],
      Levels: [],
    };
  }
}
