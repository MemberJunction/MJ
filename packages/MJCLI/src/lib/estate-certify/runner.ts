/**
 * @fileoverview Execution engine for `mj test estate-certify`.
 * Runs planned DAG layers sequentially via `spawn` (zero shell interpolation, streamed stdio,
 * process-group kill on timeout) or an injected callback, never certifies a run as `'passed'`
 * unless every planned step actually executed and passed, and composes emitted world manifests
 * through `@memberjunction/testing-engine`.
 */

import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Writable } from 'node:stream';
import {
  ComposeWorldManifests,
  WORLD_MANIFEST_SCHEMA_VERSION,
  type WorldManifest,
} from '@memberjunction/testing-engine';
import {
  LoadWorldManifestFile,
  WriteWorldManifestFile,
} from '@memberjunction/testing-engine/world-manifest/io';
import { BuildEstateCertReceipt, ESTATE_CERT_SCHEMA_VERSION } from './planner.js';
import type {
  EstateCertPlan,
  EstateCertReceipt,
  EstateDagConfig,
  EstateLayerReceipt,
  EstatePlannedLayer,
  EstatePlannedStep,
  EstateStepResult,
} from './types.js';

/** Callback invoked to execute one planned certification step without shell interpolation. */
export type EstateStepRunner = (step: EstatePlannedStep) => Promise<{
  Status: 'passed' | 'failed' | 'skipped';
  DurationMs: number;
  ExitCode?: number;
  ErrorMessage?: string;
}>;

/** Options for {@link CreateDefaultEstateStepRunner}. */
export interface DefaultEstateStepRunnerOptions {
  /** Path to the `mj` CLI entrypoint script (`packages/MJCLI/bin/run.js`). */
  CliBinPath?: string;
  /** Working directory for spawned step processes. */
  Cwd?: string;
  /** Base environment merged underneath each step's `Env`. */
  BaseEnv?: NodeJS.ProcessEnv;
  /** Optional stdout stream override (defaults to `process.stdout`). */
  Stdout?: Writable;
  /** Optional stderr stream override (defaults to `process.stderr`). */
  Stderr?: Writable;
  /** Optional grace period before escalating timeout kill from SIGTERM to SIGKILL. */
  KillGraceMs?: number;
}

/** Options controlling {@link ExecuteEstateCertPlan}. */
export interface ExecuteEstateCertPlanOptions {
  DryRun: boolean;
  ManifestOutPath?: string;
  ReceiptOutPath?: string;
  StepRunner?: EstateStepRunner;
  /** Optional override map of `AppSlug -> world-manifest.json path` for manifest composition. */
  LayerManifestPaths?: Readonly<Record<string, string>>;
}

const DEFAULT_CLI_BIN_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../bin/run.js',
);

const STDERR_TAIL_MAX_BYTES = 16 * 1024; // 16 KiB stderr tail retained for receipt diagnostics
const DEFAULT_KILL_GRACE_MS = 5_000; // 5s grace period between SIGTERM and SIGKILL on timeout

function appendBoundedTail(current: string, chunk: string): string {
  const combined = current + chunk;
  if (Buffer.byteLength(combined, 'utf8') <= STDERR_TAIL_MAX_BYTES) {
    return combined;
  }
  const buf = Buffer.from(combined, 'utf8');
  return buf.subarray(buf.length - STDERR_TAIL_MAX_BYTES).toString('utf8');
}

function killProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) {
    return;
  }
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Fallback to killing the direct child pid if process group is unavailable.
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Process already exited.
  }
}

function runSpawnedStep(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string | undefined,
  timeoutMs: number | undefined,
  stdoutTarget: Writable,
  stderrTarget: Writable,
  killGraceMs: number,
): Promise<{ ExitCode: number; ErrorMessage?: string }> {
  return new Promise((res) => {
    const child = spawn(command, [...args], {
      env,
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    let stderrTail = '';
    let timedOut = false;
    let settled = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let killGraceTimer: ReturnType<typeof setTimeout> | undefined;

    const forwardedSignals: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
    const signalHandlers = new Map<NodeJS.Signals, () => void>();
    const cleanupSignalHandlers = (): void => {
      for (const [sig, handler] of signalHandlers) {
        process.off(sig, handler);
      }
      signalHandlers.clear();
    };

    const finish = (outcome: { ExitCode: number; ErrorMessage?: string }): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupSignalHandlers();
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      if (killGraceTimer) {
        clearTimeout(killGraceTimer);
      }
      res(outcome);
    };

    const onParentSignal = (sig: NodeJS.Signals): void => {
      cleanupSignalHandlers();
      killProcessGroup(child.pid, sig);
      try {
        process.kill(process.pid, sig);
      } catch {
        // Process is already exiting.
      }
    };
    for (const sig of forwardedSignals) {
      const handler = (): void => {
        onParentSignal(sig);
      };
      signalHandlers.set(sig, handler);
      process.on(sig, handler);
    }

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdoutTarget.write(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stderrTail = appendBoundedTail(stderrTail, text);
      stderrTarget.write(chunk);
    });

    if (timeoutMs !== undefined && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child.pid, 'SIGTERM');
        killGraceTimer = setTimeout(() => {
          killProcessGroup(child.pid, 'SIGKILL');
        }, killGraceMs);
        killGraceTimer.unref?.();
      }, timeoutMs);
    }

    child.on('error', (error) => {
      const errObj = error as NodeJS.ErrnoException;
      const code = typeof errObj.code === 'number' ? errObj.code : 1;
      finish({ ExitCode: code, ErrorMessage: stderrTail.trim() || errObj.message });
    });

    child.on('close', (code, signal) => {
      if (timedOut) {
        killProcessGroup(child.pid, 'SIGKILL');
        const tail = stderrTail.trim();
        finish({
          ExitCode: code && code !== 0 ? code : 124,
          ErrorMessage: tail
            ? `Step timed out after ${timeoutMs}ms: ${tail}`
            : `Step timed out after ${timeoutMs}ms`,
        });
        return;
      }
      if (code === 0) {
        finish({ ExitCode: 0 });
        return;
      }
      const exitCode = code ?? 1;
      const fallbackMsg = signal ? `terminated by signal ${signal}` : `exit code ${exitCode}`;
      finish({ ExitCode: exitCode, ErrorMessage: stderrTail.trim() || fallbackMsg });
    });
  });
}

/**
 * Creates the live {@link EstateStepRunner} that executes planned `mj` and Node commands
 * via `spawn` with streamed stdio, zero shell interpolation, process-group timeout kills,
 * and real `DB_PLATFORM` / `MJ_ESTATE_*` env vars.
 */
export function CreateDefaultEstateStepRunner(
  options: DefaultEstateStepRunnerOptions = {},
): EstateStepRunner {
  const cliBinPath = options.CliBinPath ?? DEFAULT_CLI_BIN_PATH;
  const baseEnv = options.BaseEnv ?? process.env;
  const stdoutTarget = options.Stdout ?? process.stdout;
  const stderrTarget = options.Stderr ?? process.stderr;
  const killGraceMs = options.KillGraceMs ?? DEFAULT_KILL_GRACE_MS;

  return async (step: EstatePlannedStep) => {
    const startedAt = Date.now();
    const command = step.Command === 'mj' ? process.execPath : step.Command;
    const args = step.Command === 'mj' ? [cliBinPath, ...step.Args] : step.Args;
    const env: NodeJS.ProcessEnv = { ...baseEnv, ...step.Env };
    const repetitions = Math.max(1, step.Repetitions ?? 1);

    for (let attempt = 1; attempt <= repetitions; attempt += 1) {
      const outcome = await runSpawnedStep(
        command,
        args,
        env,
        options.Cwd,
        step.TimeoutMs,
        stdoutTarget,
        stderrTarget,
        killGraceMs,
      );
      if (outcome.ExitCode !== 0) {
        return {
          Status: 'failed',
          DurationMs: Date.now() - startedAt,
          ExitCode: outcome.ExitCode,
          ErrorMessage:
            repetitions > 1
              ? `Repetition ${attempt}/${repetitions} failed (exit ${outcome.ExitCode}): ${outcome.ErrorMessage ?? 'unknown error'}`
              : `Step exited with code ${outcome.ExitCode}: ${outcome.ErrorMessage ?? 'unknown error'}`,
        };
      }
    }

    return {
      Status: 'passed',
      DurationMs: Date.now() - startedAt,
      ExitCode: 0,
    };
  };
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

function buildEmptyLayerManifest(plan: EstateCertPlan, layer: EstatePlannedLayer): WorldManifest {
  return {
    SchemaVersion: WORLD_MANIFEST_SCHEMA_VERSION,
    Layer: {
      AppSlug: layer.AppSlug,
      Version: plan.Ref,
      GitSha: layer.GitSha,
      HasNewCommitsSincePriorEdge: layer.HasNewCommitsSincePriorEdge,
      DependsOn: [...layer.DependsOn],
    },
    Identities: {},
    Records: {},
    SecurityExpectations: [],
    UiCoverageMap: [],
    GeneratedAt: plan.GeneratedAt,
  };
}

async function composeManifestFromPlan(
  plan: EstateCertPlan,
  layerManifestPaths?: Readonly<Record<string, string>>,
): Promise<WorldManifest> {
  if (plan.Layers.length === 0) {
    return {
      SchemaVersion: WORLD_MANIFEST_SCHEMA_VERSION,
      Layer: {
        AppSlug: 'core-mj',
        Version: plan.Ref,
        GitSha: plan.GitSha,
        HasNewCommitsSincePriorEdge: false,
        DependsOn: [],
      },
      Layers: [],
      Identities: {},
      Records: {},
      SecurityExpectations: [],
      UiCoverageMap: [],
      GeneratedAt: plan.GeneratedAt,
    };
  }

  const manifests: WorldManifest[] = [];
  for (const layer of plan.Layers) {
    const manifestPath = layerManifestPaths?.[layer.AppSlug] ?? layer.WorldManifestPath;
    if (manifestPath) {
      manifests.push(await LoadWorldManifestFile(manifestPath));
    } else {
      manifests.push(buildEmptyLayerManifest(plan, layer));
    }
  }
  return ComposeWorldManifests(manifests);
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
  return uiSteps.every((s) => s.Status === 'passed') ? 'passed' : 'failed';
}

function computeLayerStatus(
  dryRun: boolean,
  stepResults: readonly EstateStepResult[],
): EstateLayerReceipt['Status'] {
  if (dryRun) {
    return 'planned';
  }
  if (stepResults.length === 0) {
    return 'skipped';
  }
  if (stepResults.some((s) => s.Status === 'failed')) {
    return 'failed';
  }
  if (stepResults.every((s) => s.Status === 'passed')) {
    return 'passed';
  }
  return 'skipped';
}

/**
 * Executes an {@link EstateCertPlan} in topological order (or emits a dry-run plan receipt)
 * and persists the composed world manifest and SHA-bound receipt even when a step fails mid-run.
 *
 * Certification invariant: `OverallStatus` is `'passed'` ONLY when every planned layer and step
 * actually executed and returned `'passed'`. A missing `StepRunner` or any `'skipped'` step in
 * non-dry-run mode produces `OverallStatus: 'failed'`.
 */
export async function ExecuteEstateCertPlan(
  plan: EstateCertPlan,
  options: ExecuteEstateCertPlanOptions,
): Promise<EstateCertReceipt> {
  const layerReceipts: EstateLayerReceipt[] = [];
  let failed = false;
  let allStepsPassed = plan.Layers.length > 0;

  for (const layer of plan.Layers) {
    const stepResults: EstateStepResult[] = [];
    if (layer.Steps.length === 0) {
      allStepsPassed = false;
    }

    for (const step of layer.Steps) {
      if (options.DryRun) {
        stepResults.push({
          StepId: step.StepId,
          Kind: step.Kind,
          Dialect: step.Dialect,
          Status: 'planned',
          DurationMs: 0,
        });
        continue;
      }

      if (!options.StepRunner) {
        failed = true;
        allStepsPassed = false;
        stepResults.push({
          StepId: step.StepId,
          Kind: step.Kind,
          Dialect: step.Dialect,
          Status: 'skipped',
          DurationMs: 0,
          ErrorMessage: 'No StepRunner configured for non-dry-run execution',
        });
        continue;
      }

      if (failed) {
        allStepsPassed = false;
        stepResults.push({
          StepId: step.StepId,
          Kind: step.Kind,
          Dialect: step.Dialect,
          Status: 'skipped',
          DurationMs: 0,
          ErrorMessage: 'Skipped due to earlier failure',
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
        if (res.Status !== 'passed') {
          allStepsPassed = false;
          if (res.Status === 'failed') {
            failed = true;
          }
        }
      } catch (error) {
        failed = true;
        allStepsPassed = false;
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
      Status: computeLayerStatus(options.DryRun, stepResults),
      StepResults: stepResults,
    });
  }

  let overallStatus: EstateCertReceipt['OverallStatus'] = options.DryRun
    ? 'planned'
    : (allStepsPassed && !failed ? 'passed' : 'failed');
  let manifestError: string | undefined;

  if (options.ManifestOutPath) {
    try {
      const manifest = await composeManifestFromPlan(plan, options.LayerManifestPaths);
      await WriteWorldManifestFile(options.ManifestOutPath, manifest);
    } catch (error) {
      manifestError = error instanceof Error ? error.message : String(error);
      overallStatus = 'failed';
    }
  }

  const receipt = BuildEstateCertReceipt(
    plan,
    layerReceipts,
    computeUiRegressionStatus(layerReceipts, options.DryRun),
    overallStatus,
    manifestError,
  );
  if (options.ReceiptOutPath) {
    await writeJsonFile(options.ReceiptOutPath, receipt);
  }
  return receipt;
}
