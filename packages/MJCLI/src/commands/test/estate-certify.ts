import { Command, Flags } from '@oclif/core';
import { execFileSync } from 'node:child_process';
import {
  BuildEstateCertPlan,
  CreateDefaultEstateStepRunner,
  DEFAULT_ESTATE_DAG,
  ExecuteEstateCertPlan,
  LoadEstateDagConfig,
  ParseDialects,
  type EstateLayerConfig,
  type EstateStepRunner,
  type EstateTier,
} from '../../lib/estate-certify/index.js';

function resolveGitSha(ref: string): string {
  try {
    return execFileSync('git', ['rev-parse', ref], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return ref;
  }
}

function hasCommitsSinceTag(layer: EstateLayerConfig, ref: string): boolean {
  if (layer.HasNewCommitsSincePriorEdge !== undefined) {
    return layer.HasNewCommitsSincePriorEdge;
  }
  if (!layer.LastEdgeTag) {
    return true;
  }
  try {
    const countRaw = execFileSync(
      'git',
      ['rev-list', '--count', `${layer.LastEdgeTag}..${ref}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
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
  };

  /** Overridable hook returning the live {@link EstateStepRunner} (defaults to real `execFile` runner). */
  protected createStepRunner(): EstateStepRunner | undefined {
    return CreateDefaultEstateStepRunner();
  }

  async run(): Promise<void> {
    const { flags } = await this.parse(TestEstateCertify);
    const tier = flags.tier as EstateTier;
    const dialects = ParseDialects(flags.dialects);
    const dag = flags['dag-config'] ? await LoadEstateDagConfig(flags['dag-config']) : DEFAULT_ESTATE_DAG;
    const selectedApps = flags.apps ? flags.apps.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const gitSha = resolveGitSha(flags.ref);

    const plan = BuildEstateCertPlan({
      Ref: flags.ref,
      GitSha: gitSha,
      Tier: tier,
      Dialects: dialects,
      BenchEnabled: flags.bench,
      Dag: dag,
      SelectedApps: selectedApps,
      HasNewCommitsResolver: (layer) => hasCommitsSinceTag(layer, flags.ref),
    });

    const dryRun = flags['dry-run'];
    const stepRunner = dryRun ? undefined : this.createStepRunner();
    const receipt = await ExecuteEstateCertPlan(plan, {
      DryRun: dryRun,
      ManifestOutPath: flags['manifest-out'],
      ReceiptOutPath: flags['receipt-out'],
      StepRunner: stepRunner,
    });

    this.log(JSON.stringify({ Plan: plan, Receipt: receipt }, null, 2));
    if (!dryRun && receipt.OverallStatus !== 'passed') {
      this.exit(1);
    }
  }
}
