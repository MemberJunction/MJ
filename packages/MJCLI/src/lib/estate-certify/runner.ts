/**
 * @fileoverview Execution engine for `mj test estate-certify`.
 * Runs planned DAG layers sequentially via an injected callback (never shell interpolation)
 * and always writes the world manifest + SHA-bound receipt, even on partial failure.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { BuildEstateCertReceipt, ESTATE_CERT_SCHEMA_VERSION } from './planner.js';
import type {
  EstateCertPlan,
  EstateCertReceipt,
  EstateDagConfig,
  EstateLayerReceipt,
  EstatePlannedStep,
  EstateStepResult,
} from './types.js';

/** Callback invoked to execute one planned certification step without shell interpolation. */
export type EstateStepRunner = (step: EstatePlannedStep) => Promise<{
  Status: 'passed' | 'failed' | 'skipped';
  DurationMs: number;
  ErrorMessage?: string;
}>;

/** Options controlling {@link ExecuteEstateCertPlan}. */
export interface ExecuteEstateCertPlanOptions {
  DryRun: boolean;
  ManifestOutPath?: string;
  ReceiptOutPath?: string;
  StepRunner?: EstateStepRunner;
}

/** Minimal world-manifest artifact written by estate certification. */
interface EmittedWorldManifest {
  SchemaVersion: 1;
  Layer: {
    AppSlug: string;
    Version: string;
    GitSha: string;
    HasNewCommitsSincePriorEdge: boolean;
    DependsOn: string[];
  };
  Layers: Array<{
    AppSlug: string;
    Version: string;
    GitSha: string;
    HasNewCommitsSincePriorEdge: boolean;
    DependsOn: string[];
  }>;
  Identities: Record<string, never>;
  Records: Record<string, never>;
  SecurityExpectations: never[];
  UiCoverageMap: never[];
  GeneratedAt: string;
}

/** Loads and validates an {@link EstateDagConfig} JSON file. */
export async function LoadEstateDagConfig(filePath: string): Promise<EstateDagConfig> {
  const raw = await readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<EstateDagConfig>;
  if (parsed.SchemaVersion !== ESTATE_CERT_SCHEMA_VERSION || !Array.isArray(parsed.Layers)) {
    throw new Error(`Invalid estate DAG config at '${filePath}': expected { SchemaVersion: 1, Layers: [...] }`);
  }
  return parsed as EstateDagConfig;
}

function buildManifestFromPlan(plan: EstateCertPlan): EmittedWorldManifest {
  const layers = plan.Layers.map((l) => ({
    AppSlug: l.AppSlug,
    Version: plan.Ref,
    GitSha: l.GitSha,
    HasNewCommitsSincePriorEdge: l.HasNewCommitsSincePriorEdge,
    DependsOn: [...l.DependsOn],
  }));
  const top = layers[layers.length - 1] ?? {
    AppSlug: 'core-mj',
    Version: plan.Ref,
    GitSha: plan.GitSha,
    HasNewCommitsSincePriorEdge: false,
    DependsOn: [],
  };
  return {
    SchemaVersion: ESTATE_CERT_SCHEMA_VERSION,
    Layer: top,
    Layers: layers,
    Identities: {},
    Records: {},
    SecurityExpectations: [],
    UiCoverageMap: [],
    GeneratedAt: plan.GeneratedAt,
  };
}

async function writeJsonFile(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function computeUiRegressionStatus(
  layerReceipts: readonly EstateLayerReceipt[],
  dryRun: boolean,
): EstateCertReceipt['UiRegressionStatus'] {
  if (dryRun) {
    return 'planned';
  }
  const uiSteps = layerReceipts.flatMap((l) => l.StepResults.filter((s) => s.Kind === 'ui-regression'));
  if (uiSteps.length === 0 || uiSteps.every((s) => s.Status === 'skipped')) {
    return 'skipped';
  }
  return uiSteps.some((s) => s.Status === 'failed') ? 'failed' : 'passed';
}

/**
 * Executes an {@link EstateCertPlan} in topological order (or emits a dry-run plan receipt)
 * and persists the manifest and SHA-bound receipt even when a step fails mid-run.
 */
export async function ExecuteEstateCertPlan(
  plan: EstateCertPlan,
  options: ExecuteEstateCertPlanOptions,
): Promise<EstateCertReceipt> {
  const layerReceipts: EstateLayerReceipt[] = [];
  let failed = false;

  for (const layer of plan.Layers) {
    const stepResults: EstateStepResult[] = [];
    let layerFailed = false;

    for (const step of layer.Steps) {
      if (options.DryRun || !options.StepRunner) {
        stepResults.push({
          StepId: step.StepId,
          Kind: step.Kind,
          Dialect: step.Dialect,
          Status: options.DryRun ? 'planned' : 'skipped',
          DurationMs: 0,
        });
        continue;
      }

      if (failed) {
        stepResults.push({
          StepId: step.StepId,
          Kind: step.Kind,
          Dialect: step.Dialect,
          Status: 'skipped',
          DurationMs: 0,
          ErrorMessage: 'Skipped due to earlier layer failure',
        });
        continue;
      }

      try {
        const res = await options.StepRunner(step);
        stepResults.push({
          StepId: step.StepId,
          Kind: step.Kind,
          Dialect: step.Dialect,
          Status: res.Status,
          DurationMs: res.DurationMs,
          ErrorMessage: res.ErrorMessage,
        });
        if (res.Status === 'failed') {
          layerFailed = true;
          failed = true;
        }
      } catch (error) {
        layerFailed = true;
        failed = true;
        stepResults.push({
          StepId: step.StepId,
          Kind: step.Kind,
          Dialect: step.Dialect,
          Status: 'failed',
          DurationMs: 0,
          ErrorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    }

    layerReceipts.push({
      AppSlug: layer.AppSlug,
      Layer: layer.Layer,
      GitSha: layer.GitSha,
      HasNewCommitsSincePriorEdge: layer.HasNewCommitsSincePriorEdge,
      ReleaseAction: layer.ReleaseAction,
      TestAction: layer.TestAction,
      Status: options.DryRun ? 'planned' : (layerFailed ? 'failed' : (options.StepRunner ? 'passed' : 'skipped')),
      StepResults: stepResults,
    });
  }

  const overallStatus: EstateCertReceipt['OverallStatus'] = options.DryRun
    ? 'planned'
    : (failed ? 'failed' : 'passed');
  const receipt = BuildEstateCertReceipt(
    plan,
    layerReceipts,
    computeUiRegressionStatus(layerReceipts, options.DryRun),
    overallStatus,
  );

  if (options.ManifestOutPath) {
    await writeJsonFile(options.ManifestOutPath, buildManifestFromPlan(plan));
  }
  if (options.ReceiptOutPath) {
    await writeJsonFile(options.ReceiptOutPath, receipt);
  }
  return receipt;
}
