/**
 * @fileoverview Execution engine for `mj test estate-certify`.
 * Runs planned DAG layers sequentially via `spawn` (zero shell interpolation, streamed stdio,
 * process-group kill on timeout) or an injected callback, never certifies a run as `'passed'`
 * unless every planned step actually executed and passed, and composes emitted world manifests
 * through `@memberjunction/testing-engine`.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, posix as posixPath, relative, resolve, sep } from 'node:path';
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
import {
  BuildEstateCertReceipt,
  DEFAULT_COMPOSE_KILL_GRACE_MS,
  DEFAULT_ESTATE_CONCURRENCY,
  DialectToDbPlatform,
  ESTATE_CERT_SCHEMA_VERSION,
  FULL_GIT_SHA_PATTERN,
  ParseConcurrency,
} from './planner.js';
import type {
  EstateCertPlan,
  EstateCertReceipt,
  EstateDagConfig,
  EstateLayerReceipt,
  EstatePlannedLayer,
  EstatePlannedStep,
  EstateStepKind,
  EstateStepResult,
} from './types.js';

/** Execution context supplied to {@link EstateStepRunner} alongside each planned step. */
export interface EstateStepExecutionContext {
  /** Zero-based topological execution level index of this step's layer. */
  LevelIndex: number;
  /** Maximum number of independent layers allowed concurrently at this level. */
  Concurrency: number;
  /** Composed WorldManifest produced by all completed upstream levels (undefined at Level 0). */
  UpstreamManifest?: WorldManifest;
}

/** Callback invoked to execute one planned certification step without shell interpolation. */
export type EstateStepRunner = (
  step: EstatePlannedStep,
  context?: EstateStepExecutionContext,
) => Promise<{
  Status: 'passed' | 'failed' | 'skipped';
  DurationMs: number;
  ExitCode?: number;
  ErrorMessage?: string;
}>;

/** Signal listener and re-raise hooks used by {@link CreateDefaultEstateStepRunner} (injectable in unit tests). */
export interface EstateSignalHooks {
  On: (signal: NodeJS.Signals, listener: () => void) => void;
  Off: (signal: NodeJS.Signals, listener: () => void) => void;
  Reraise: (signal: NodeJS.Signals) => void;
}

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
  /** Optional grace period for draining child stdio after forwarding SIGINT/SIGTERM before SIGKILL and re-raising. */
  TeardownGraceMs?: number;
  /** Optional signal registration and re-raise hooks (defaults to `process.on`/`off`/`kill`). */
  SignalHooks?: EstateSignalHooks;
}

/** Options controlling {@link ExecuteEstateCertPlan}. */
export interface ExecuteEstateCertPlanOptions {
  DryRun: boolean;
  ManifestOutPath?: string;
  ReceiptOutPath?: string;
  StepRunner?: EstateStepRunner;
  /** Optional override map of `AppSlug -> world-manifest.json path` for manifest composition. */
  LayerManifestPaths?: Readonly<Record<string, string>>;
  /** Optional override for max concurrent apps executed within a topological level. */
  Concurrency?: number;
  /** Base environment merged under each step's `Env` when computing DB lock keys (defaults to `process.env`). */
  BaseEnv?: NodeJS.ProcessEnv;
  /** Optional SHA-256 hash of the immutable `release-manifest.json` bound into the emitted receipt. */
  ReleaseManifestHash?: string;
}

const DEFAULT_CLI_BIN_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../bin/run.js',
);

const STDERR_TAIL_MAX_BYTES = 16 * 1024; // 16 KiB stderr tail retained for receipt diagnostics
const CODEGEN_SQL_OUTPUT_DIR_PREFIX = 'mj-estate-codegen-sql-';
const SYNC_PUSH_TEMP_DIR_PREFIX = 'mj-estate-sync-';
const SYNC_CONFIG_FILENAME = '.mj-sync.json';
const ENCLOSING_ROOT_MARKERS: readonly string[] = ['package.json', 'mj-app.json', '.git'];
export const DEFAULT_KILL_GRACE_MS = 5_000; // 5s grace period between SIGTERM and SIGKILL on timeout
const SIGNAL_EXIT_CODES: Partial<Record<NodeJS.Signals, number>> = {
  SIGINT: 130, // POSIX 128 + SIGINT(2)
  SIGTERM: 143, // POSIX 128 + SIGTERM(15)
};

function createDefaultSignalHooks(): EstateSignalHooks {
  return {
    On: (signal, listener) => {
      process.on(signal, listener);
    },
    Off: (signal, listener) => {
      process.off(signal, listener);
    },
    Reraise: (signal) => {
      try {
        process.kill(process.pid, signal);
      } catch {
        // Process is already exiting.
      }
    },
  };
}

function resolveStepKillGraceMs(step: EstatePlannedStep, overrideMs?: number): number {
  if (overrideMs !== undefined) {
    return overrideMs;
  }
  if (step.KillGraceMs !== undefined) {
    return step.KillGraceMs;
  }
  return step.Kind === 'ui-regression' ? DEFAULT_COMPOSE_KILL_GRACE_MS : DEFAULT_KILL_GRACE_MS;
}

function resolveStepTeardownGraceMs(
  step: EstatePlannedStep,
  options: DefaultEstateStepRunnerOptions,
): number {
  if (options.TeardownGraceMs !== undefined) {
    return options.TeardownGraceMs;
  }
  return resolveStepKillGraceMs(step, options.KillGraceMs);
}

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
  teardownGraceMs: number,
  signalHooks: EstateSignalHooks,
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
    let pendingSignal: NodeJS.Signals | undefined;
    let reRaised = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let killGraceTimer: ReturnType<typeof setTimeout> | undefined;
    let teardownGraceTimer: ReturnType<typeof setTimeout> | undefined;

    const forwardedSignals: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
    const signalHandlers = new Map<NodeJS.Signals, () => void>();
    const cleanupSignalHandlers = (): void => {
      for (const [sig, handler] of signalHandlers) {
        signalHooks.Off(sig, handler);
      }
      signalHandlers.clear();
    };
    const clearTimers = (): void => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (killGraceTimer) {
        clearTimeout(killGraceTimer);
        killGraceTimer = undefined;
      }
      if (teardownGraceTimer) {
        clearTimeout(teardownGraceTimer);
        teardownGraceTimer = undefined;
      }
    };
    const finalizeSignalTeardown = (): void => {
      if (reRaised || !pendingSignal) {
        return;
      }
      reRaised = true;
      const sig = pendingSignal;
      clearTimers();
      cleanupSignalHandlers();
      signalHooks.Reraise(sig);
    };

    const finish = (outcome: { ExitCode: number; ErrorMessage?: string }): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimers();
      if (pendingSignal) {
        res(outcome);
        finalizeSignalTeardown();
        return;
      }
      cleanupSignalHandlers();
      res(outcome);
    };

    const onParentSignal = (sig: NodeJS.Signals): void => {
      if (pendingSignal) {
        return;
      }
      pendingSignal = sig;
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (killGraceTimer) {
        clearTimeout(killGraceTimer);
        killGraceTimer = undefined;
      }
      if (!timedOut) {
        killProcessGroup(child.pid, sig);
      }
      // Keep the parent alive draining child stdout/stderr until 'close' or teardown grace expires.
      teardownGraceTimer = setTimeout(() => {
        killProcessGroup(child.pid, 'SIGKILL');
        finalizeSignalTeardown();
      }, teardownGraceMs);
    };
    for (const sig of forwardedSignals) {
      const handler = (): void => {
        onParentSignal(sig);
      };
      signalHandlers.set(sig, handler);
      signalHooks.On(sig, handler);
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
      if (pendingSignal) {
        const tail = stderrTail.trim();
        const fallbackCode = SIGNAL_EXIT_CODES[pendingSignal] ?? 143;
        const exitCode = code && code !== 0 ? code : fallbackCode;
        finish({
          ExitCode: exitCode,
          ErrorMessage: tail
            ? `Step interrupted by ${pendingSignal}: ${tail}`
            : `Step interrupted by ${pendingSignal}`,
        });
        return;
      }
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

interface IsolatedStepArgs {
  Args: string[];
  TempDir?: string;
}

function hasCliFlag(args: readonly string[], flagName: string): boolean {
  const prefix = `${flagName}=`;
  return args.some((arg) => arg === flagName || arg.startsWith(prefix));
}

function findDirFlagArg(
  args: readonly string[],
): { Index: number; Form: 'separate' | 'equals'; Value: string } | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dir') {
      return { Index: i, Form: 'separate', Value: args[i + 1] ?? '' };
    }
    if (arg.startsWith('--dir=')) {
      return { Index: i, Form: 'equals', Value: arg.slice('--dir='.length) };
    }
  }
  return undefined;
}

async function prepareCodegenIsolatedArgs(args: readonly string[]): Promise<IsolatedStepArgs> {
  if (hasCliFlag(args, '--sql-output-dir')) {
    return { Args: [...args] };
  }
  const tempSqlDir = await mkdtemp(join(tmpdir(), CODEGEN_SQL_OUTPUT_DIR_PREFIX));
  return {
    Args: [...args, '--sql-output-dir', tempSqlDir],
    TempDir: tempSqlDir,
  };
}

function isStrictRelativeSubpath(relPath: string): boolean {
  return (
    relPath.length > 0 &&
    relPath !== '.' &&
    relPath !== '..' &&
    !relPath.startsWith(`..${sep}`) &&
    !isAbsolute(relPath)
  );
}

function isSameOrInsidePath(targetPath: string, containerPath: string): boolean {
  const rel = relative(containerPath, targetPath);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function findEnclosingHostRoot(realSourceDir: string): string {
  const parentDir = dirname(realSourceDir);
  if (parentDir === realSourceDir) {
    return realSourceDir;
  }
  let cursor = parentDir;
  while (true) {
    if (ENCLOSING_ROOT_MARKERS.some((marker) => existsSync(join(cursor, marker)))) {
      return cursor;
    }
    const next = dirname(cursor);
    if (next === cursor) {
      return parentDir;
    }
    cursor = next;
  }
}

async function resolveSyncHostRoot(
  realSourceDir: string,
  baseCwd: string,
): Promise<{ HostRoot: string; RelDir: string }> {
  let realStepCwd: string | undefined;
  try {
    realStepCwd = await realpath(baseCwd);
  } catch {
    realStepCwd = undefined;
  }
  if (realStepCwd) {
    const relFromCwd = relative(realStepCwd, realSourceDir);
    if (relFromCwd === '') {
      throw new Error(
        `Cannot isolate sync-push --dir '${realSourceDir}': directory equals working directory '${realStepCwd}'.`,
      );
    }
    if (isStrictRelativeSubpath(relFromCwd)) {
      return { HostRoot: realStepCwd, RelDir: relFromCwd };
    }
  }
  const enclosingRoot = findEnclosingHostRoot(realSourceDir);
  const relFromRoot = relative(enclosingRoot, realSourceDir);
  if (!isStrictRelativeSubpath(relFromRoot)) {
    throw new Error(
      `Cannot isolate sync-push --dir '${realSourceDir}': could not derive a strict relative path from host root '${enclosingRoot}'.`,
    );
  }
  return { HostRoot: enclosingRoot, RelDir: relFromRoot };
}

async function mirrorAncestorLevel(
  realDir: string,
  stagedDir: string,
  excludedSegment: string,
): Promise<void> {
  const entries = await readdir(realDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === excludedSegment) {
      continue;
    }
    const realEntryPath = join(realDir, entry.name);
    const stagedEntryPath = join(stagedDir, entry.name);
    if (entry.name === SYNC_CONFIG_FILENAME) {
      try {
        const entryStat = await stat(realEntryPath);
        if (entryStat.isFile()) {
          await copyFile(realEntryPath, stagedEntryPath);
          continue;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        throw error;
      }
    }
    const symlinkType = process.platform === 'win32' && entry.isDirectory() ? 'junction' : undefined;
    await symlink(realEntryPath, stagedEntryPath, symlinkType);
  }
}

async function mirrorAncestorsToStagedDir(
  hostRoot: string,
  tempRoot: string,
  relDir: string,
): Promise<string> {
  const segments = relDir.split(sep).filter((segment) => segment.length > 0);
  let currentReal = hostRoot;
  let currentStaged = tempRoot;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    await mirrorAncestorLevel(currentReal, currentStaged, segment);
    if (i < segments.length - 1) {
      currentReal = join(currentReal, segment);
      currentStaged = join(currentStaged, segment);
      await mkdir(currentStaged, { recursive: true });
    }
  }
  return join(tempRoot, relDir);
}

async function sanitizeStagedSymlink(
  entryPath: string,
  realStagedDir: string,
  realSourceDir: string,
  realHostRoot: string,
  activeDirTargets: Set<string>,
): Promise<void> {
  const rawTarget = await readlink(entryPath);
  let resolvedTarget: string;
  try {
    resolvedTarget = await realpath(entryPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      const lexicalTarget = resolve(dirname(entryPath), rawTarget);
      if (isSameOrInsidePath(lexicalTarget, realStagedDir)) {
        return;
      }
      throw new Error(
        `Refusing to keep dangling symlink '${entryPath}' -> '${rawTarget}' escaping staged directory '${realStagedDir}'.`,
      );
    }
    throw error;
  }

  if (isSameOrInsidePath(resolvedTarget, realStagedDir)) {
    return;
  }

  if (!isSameOrInsidePath(resolvedTarget, realSourceDir) && !isSameOrInsidePath(resolvedTarget, realHostRoot)) {
    throw new Error(
      `Refusing to keep symlink '${entryPath}' -> '${rawTarget}' resolving outside source root '${realHostRoot}' ('${resolvedTarget}').`,
    );
  }

  const targetStat = await stat(resolvedTarget);
  if (targetStat.isDirectory() && activeDirTargets.has(resolvedTarget)) {
    throw new Error(
      `Refusing to materialize cyclic directory symlink '${entryPath}' -> '${resolvedTarget}'.`,
    );
  }

  await unlink(entryPath);
  if (targetStat.isDirectory()) {
    await cp(resolvedTarget, entryPath, { recursive: true, verbatimSymlinks: true, force: true });
    activeDirTargets.add(resolvedTarget);
    try {
      await sanitizeStagedSymlinks(entryPath, realStagedDir, realSourceDir, realHostRoot, activeDirTargets);
    } finally {
      activeDirTargets.delete(resolvedTarget);
    }
    return;
  }
  await copyFile(resolvedTarget, entryPath);
}

async function sanitizeStagedSymlinks(
  dirPath: string,
  realStagedDir: string,
  realSourceDir: string,
  realHostRoot: string,
  activeDirTargets: Set<string>,
): Promise<void> {
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = join(dirPath, entry.name);
    if (entry.isSymbolicLink()) {
      await sanitizeStagedSymlink(entryPath, realStagedDir, realSourceDir, realHostRoot, activeDirTargets);
    } else if (entry.isDirectory()) {
      await sanitizeStagedSymlinks(entryPath, realStagedDir, realSourceDir, realHostRoot, activeDirTargets);
    }
  }
}

async function prepareSyncPushIsolatedArgs(
  args: readonly string[],
  baseCwd: string,
): Promise<IsolatedStepArgs> {
  const dirFlag = findDirFlagArg(args);
  if (!dirFlag) {
    return { Args: [...args] };
  }
  if (dirFlag.Value.trim().length === 0) {
    throw new Error('Cannot isolate sync-push step: --dir flag value is empty.');
  }
  const requestedDir = resolve(baseCwd, dirFlag.Value);
  let realSourceDir: string;
  let sourceStat: Awaited<ReturnType<typeof stat>>;
  try {
    realSourceDir = await realpath(requestedDir);
    sourceStat = await stat(realSourceDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot isolate sync-push --dir '${requestedDir}': ${message}`);
  }
  if (!sourceStat.isDirectory()) {
    throw new Error(`Cannot isolate sync-push --dir '${requestedDir}': path is not a directory.`);
  }
  const { HostRoot, RelDir } = await resolveSyncHostRoot(realSourceDir, baseCwd);
  const tempRoot = await mkdtemp(join(tmpdir(), SYNC_PUSH_TEMP_DIR_PREFIX));
  let stagedDir: string;
  try {
    stagedDir = await mirrorAncestorsToStagedDir(HostRoot, tempRoot, RelDir);
    await cp(realSourceDir, stagedDir, { recursive: true, verbatimSymlinks: true, force: true });
    const realStagedDir = await realpath(stagedDir);
    await sanitizeStagedSymlinks(
      realStagedDir,
      realStagedDir,
      realSourceDir,
      HostRoot,
      new Set<string>([realSourceDir]),
    );
  } catch (error) {
    await rm(tempRoot, { recursive: true, force: true });
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to stage sync-push --dir '${realSourceDir}' to isolated temp dir: ${message}`);
  }
  const nextArgs = [...args];
  if (dirFlag.Form === 'separate') {
    nextArgs[dirFlag.Index + 1] = stagedDir;
  } else {
    nextArgs[dirFlag.Index] = `--dir=${stagedDir}`;
  }
  return { Args: nextArgs, TempDir: tempRoot };
}

async function prepareIsolatedStepArgs(
  step: EstatePlannedStep,
  effectiveCwd: string | undefined,
): Promise<IsolatedStepArgs> {
  if (step.Kind === 'codegen') {
    return prepareCodegenIsolatedArgs(step.Args);
  }
  if (step.Kind === 'sync-push') {
    return prepareSyncPushIsolatedArgs(step.Args, effectiveCwd ?? process.cwd());
  }
  return { Args: [...step.Args] };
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
  const signalHooks = options.SignalHooks ?? createDefaultSignalHooks();

  return async (step: EstatePlannedStep) => {
    const startedAt = Date.now();
    const command = step.Command === 'mj' ? process.execPath : step.Command;
    const effectiveCwd = step.Cwd ?? options.Cwd;
    const env: NodeJS.ProcessEnv = { ...baseEnv, ...step.Env };
    const repetitions = Math.max(1, step.Repetitions ?? 1);
    const killGraceMs = resolveStepKillGraceMs(step, options.KillGraceMs);
    const teardownGraceMs = resolveStepTeardownGraceMs(step, options);

    let isolated: IsolatedStepArgs;
    try {
      isolated = await prepareIsolatedStepArgs(step, effectiveCwd);
    } catch (error) {
      return {
        Status: 'failed',
        DurationMs: Date.now() - startedAt,
        ExitCode: 1,
        ErrorMessage: error instanceof Error ? error.message : String(error),
      };
    }

    const args = step.Command === 'mj' ? [cliBinPath, ...isolated.Args] : isolated.Args;
    try {
      for (let attempt = 1; attempt <= repetitions; attempt += 1) {
        const outcome = await runSpawnedStep(
          command,
          args,
          env,
          effectiveCwd,
          step.TimeoutMs,
          stdoutTarget,
          stderrTarget,
          killGraceMs,
          teardownGraceMs,
          signalHooks,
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
    } finally {
      if (isolated.TempDir) {
        await rm(isolated.TempDir, { recursive: true, force: true });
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

function assertLayerManifestMatches(
  manifest: WorldManifest,
  layer: EstatePlannedLayer,
  manifestPath: string,
): void {
  if (manifest.Layer.AppSlug !== layer.AppSlug) {
    throw new Error(
      `World manifest '${manifestPath}' for layer '${layer.AppSlug}' has mismatched Layer.AppSlug '${manifest.Layer.AppSlug}' (expected '${layer.AppSlug}').`,
    );
  }
  // Defense in depth: LoadWorldManifestFile already enforces 40-hex GitSha via schema validation.
  if (!FULL_GIT_SHA_PATTERN.test(manifest.Layer.GitSha)) {
    throw new Error(
      `World manifest '${manifestPath}' for layer '${layer.AppSlug}' has invalid Layer.GitSha '${manifest.Layer.GitSha}' (expected a 40-hex commit SHA).`,
    );
  }
  if (manifest.Layer.GitSha.toLowerCase() !== layer.GitSha.toLowerCase()) {
    throw new Error(
      `World manifest '${manifestPath}' for layer '${layer.AppSlug}' has mismatched Layer.GitSha '${manifest.Layer.GitSha}' (expected '${layer.GitSha}').`,
    );
  }
}

async function loadAndVerifyLayerManifest(
  manifestPath: string,
  layer: EstatePlannedLayer,
): Promise<WorldManifest> {
  const manifest = await LoadWorldManifestFile(manifestPath);
  assertLayerManifestMatches(manifest, layer, manifestPath);
  return manifest;
}

function isEnoentError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

async function composeManifestFromPlan(
  plan: EstateCertPlan,
  layerManifestPaths?: Readonly<Record<string, string>>,
  dryRun = false,
): Promise<WorldManifest | undefined> {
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
      try {
        manifests.push(await loadAndVerifyLayerManifest(manifestPath, layer));
      } catch (error) {
        if (dryRun && isEnoentError(error)) {
          continue;
        }
        throw error;
      }
    } else if (!dryRun) {
      manifests.push(buildEmptyLayerManifest(plan, layer));
    }
  }
  if (manifests.length === 0) {
    return undefined;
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

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex]);
    }
  });
  await Promise.all(workers);
  return results;
}

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  public async Run<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((res) => {
      release = res;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

interface DbTargetKey {
  Platform?: string;
  Host?: string;
  Port?: string;
  Database?: string;
}

function normalizeOptionalEnv(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.toLowerCase() : undefined;
}

function resolveDbLockKey(step: EstatePlannedStep, baseEnv: NodeJS.ProcessEnv): DbTargetKey {
  const effectiveEnv: NodeJS.ProcessEnv = { ...baseEnv, ...step.Env };
  const rawPlatform = effectiveEnv.DB_PLATFORM ?? (step.Dialect ? DialectToDbPlatform(step.Dialect) : undefined);
  const platform = normalizeOptionalEnv(rawPlatform);
  const isPg = platform === 'postgresql';
  const host = normalizeOptionalEnv(effectiveEnv.DB_HOST ?? (isPg ? effectiveEnv.PG_HOST : undefined));
  const port = normalizeOptionalEnv(effectiveEnv.DB_PORT ?? (isPg ? effectiveEnv.PG_PORT : undefined));
  const database = normalizeOptionalEnv(effectiveEnv.DB_DATABASE ?? (isPg ? effectiveEnv.PG_DATABASE : undefined));
  return { Platform: platform, Host: host, Port: port, Database: database };
}

function dbTargetsConflict(a: DbTargetKey, b: DbTargetKey): boolean {
  if (a.Platform && b.Platform && a.Platform !== b.Platform) {
    return false;
  }
  // An unknown database could target any database on the platform (e.g. via mj.config.cjs).
  if (!a.Database || !b.Database) {
    return true;
  }
  if (a.Host && b.Host && a.Host !== b.Host) {
    return false;
  }
  if (a.Port && b.Port && a.Port !== b.Port) {
    return false;
  }
  return a.Database === b.Database;
}

class DbLockManager {
  private readonly active: DbTargetKey[] = [];
  private readonly queue: { Key: DbTargetKey; Resolve: () => void }[] = [];

  public async Run<T>(key: DbTargetKey, fn: () => Promise<T>): Promise<T> {
    await this.acquire(key);
    try {
      return await fn();
    } finally {
      this.release(key);
    }
  }

  private acquire(key: DbTargetKey): Promise<void> {
    const blocked =
      this.active.some((activeKey) => dbTargetsConflict(activeKey, key)) ||
      this.queue.some((waiter) => dbTargetsConflict(waiter.Key, key));
    if (!blocked) {
      this.active.push(key);
      return Promise.resolve();
    }
    return new Promise<void>((res) => {
      this.queue.push({ Key: key, Resolve: res });
    });
  }

  private release(key: DbTargetKey): void {
    const idx = this.active.indexOf(key);
    if (idx !== -1) {
      this.active.splice(idx, 1);
    }
    const stillWaiting: { Key: DbTargetKey; Resolve: () => void }[] = [];
    for (const waiter of this.queue) {
      const blocked =
        this.active.some((activeKey) => dbTargetsConflict(activeKey, waiter.Key)) ||
        stillWaiting.some((earlier) => dbTargetsConflict(earlier.Key, waiter.Key));
      if (!blocked) {
        this.active.push(waiter.Key);
        waiter.Resolve();
      } else {
        stillWaiting.push(waiter);
      }
    }
    this.queue.length = 0;
    this.queue.push(...stillWaiting);
  }
}

interface ResourceLocks {
  UiRegression: AsyncMutex;
  HostRoot: AsyncMutex;
  Db: DbLockManager;
  BaseEnv: NodeJS.ProcessEnv;
}

function createResourceLocks(baseEnv: NodeJS.ProcessEnv): ResourceLocks {
  return {
    UiRegression: new AsyncMutex(),
    HostRoot: new AsyncMutex(),
    Db: new DbLockManager(),
    BaseEnv: baseEnv,
  };
}

const HOST_ROOT_WRITING_STEP_KINDS: ReadonlySet<EstateStepKind> = new Set<EstateStepKind>([
  'sync-push',
  'codegen',
  'rls-reconcile',
  'app-install',
]);

function runWithResourceLock<T>(
  step: EstatePlannedStep,
  locks: ResourceLocks,
  fn: () => Promise<T>,
): Promise<T> {
  if (step.Kind === 'ui-regression') {
    // docker/regression/docker-compose.test.yml uses fixed project `mj-regression` and host ports 11433/14000/4200
    return locks.UiRegression.Run(fn);
  }
  const dbKey = resolveDbLockKey(step, locks.BaseEnv);
  if (HOST_ROOT_WRITING_STEP_KINDS.has(step.Kind)) {
    // Serialize every host-root-writing provisioning step (`sync-push`, `codegen`, `rls-reconcile`, `app-install`)
    // on a dedicated host-root mutex IN ADDITION to the DB lock so concurrent siblings on distinct DBs never
    // mutate host files (`package.json`, lockfile, `mj.config.cjs`, `angular.json`, generated/synced artifacts,
    // or RLS state) simultaneously.
    // Always acquire DB outer and HostRoot inner so lock order stays strictly acyclic and avoids head-of-line blocking.
    return locks.Db.Run(dbKey, () => locks.HostRoot.Run(fn));
  }
  // Concurrent layers sharing a DB (or with unknown DB on same platform) serialize; known distinct DBs run in parallel
  return locks.Db.Run(dbKey, fn);
}

function sanitizeSlugForPath(appSlug: string): string {
  return appSlug.replace(/[^a-zA-Z0-9._-]+/g, '_');
}

async function stageIsolatedUiManifestDir(
  manifestFilePath: string,
  runTempDir: string,
  appSlug: string,
): Promise<{ Dir: string; ContainerPath: string }> {
  const resolved = resolve(manifestFilePath);
  const isolatedDir = join(runTempDir, 'ui-mounts', sanitizeSlugForPath(appSlug));
  await mkdir(isolatedDir, { recursive: true });
  const fileName = 'world-manifest.json';
  await copyFile(resolved, join(isolatedDir, fileName));
  return {
    Dir: isolatedDir,
    ContainerPath: posixPath.join('/app/world-manifest', fileName),
  };
}

async function attachManifestFileEnv(
  step: EstatePlannedStep,
  manifestFilePath: string | undefined,
  runTempDir: string | undefined,
): Promise<EstatePlannedStep> {
  if (!manifestFilePath) {
    return step;
  }
  const resolved = resolve(manifestFilePath);
  const nextEnv: Record<string, string> = {
    ...step.Env,
    WORLD_MANIFEST_PATH: resolved,
    MJ_WORLD_MANIFEST_PATH: resolved,
  };
  if (step.Kind === 'ui-regression') {
    if (!runTempDir) {
      throw new Error(`Cannot mount world manifest for ui-regression step '${step.StepId}' without an isolated temp directory`);
    }
    // Copy ONLY the manifest into a dedicated per-layer temp dir so Docker never mounts a repo checkout or .env
    const staged = await stageIsolatedUiManifestDir(resolved, runTempDir, step.AppSlug);
    nextEnv.WORLD_MANIFEST_DIR = staged.Dir;
    nextEnv.WORLD_MANIFEST_PATH = staged.ContainerPath;
  }
  return {
    ...step,
    Env: nextEnv,
  };
}

async function canonicalizePathForComparison(filePath: string): Promise<string> {
  const abs = resolve(filePath);
  try {
    return await realpath(abs);
  } catch {
    return abs;
  }
}

async function findManifestOutInputCollision(
  plan: EstateCertPlan,
  options: ExecuteEstateCertPlanOptions,
): Promise<string | undefined> {
  if (!options.ManifestOutPath) {
    return undefined;
  }
  const resolvedOut = resolve(options.ManifestOutPath);
  const canonicalOut = await canonicalizePathForComparison(options.ManifestOutPath);
  for (const layer of plan.Layers) {
    const candidates = [
      layer.WorldManifestPath,
      options.LayerManifestPaths?.[layer.AppSlug],
    ].filter((p): p is string => Boolean(p));
    for (const inputPath of candidates) {
      const resolvedInput = resolve(inputPath);
      const canonicalInput = await canonicalizePathForComparison(inputPath);
      if (resolvedOut === resolvedInput || canonicalOut === canonicalInput) {
        return (
          `ManifestOutPath '${options.ManifestOutPath}' matches input manifest '${inputPath}' ` +
          `for layer '${layer.AppSlug}'. Refusing to delete or overwrite an input manifest.`
        );
      }
    }
  }
  return undefined;
}

async function prepareLayerManifestFile(
  layer: EstatePlannedLayer,
  runTempDir: string,
  upstreamManifest: WorldManifest | undefined,
  upstreamManifestPath: string | undefined,
  layerManifestPaths: Readonly<Record<string, string>> | undefined,
): Promise<string | undefined> {
  const ownManifestPath = layerManifestPaths?.[layer.AppSlug] ?? layer.WorldManifestPath;
  const hasOwnFile = ownManifestPath !== undefined && existsSync(ownManifestPath);
  if (!hasOwnFile) {
    return upstreamManifestPath;
  }
  const ownManifest = await loadAndVerifyLayerManifest(ownManifestPath, layer);
  const composed = upstreamManifest
    ? ComposeWorldManifests([upstreamManifest, ownManifest])
    : ownManifest;
  const perLayerFile = join(runTempDir, 'layers', sanitizeSlugForPath(layer.AppSlug), 'world-manifest.json');
  await WriteWorldManifestFile(perLayerFile, composed);
  return perLayerFile;
}

function makeStepResult(
  step: EstatePlannedStep,
  status: EstateStepResult['Status'],
  durationMs: number,
  error?: string,
): EstateStepResult {
  return {
    StepId: step.StepId,
    Kind: step.Kind,
    Dialect: step.Dialect,
    Status: status,
    DurationMs: durationMs,
    ...(error !== undefined ? { Error: error, ErrorMessage: error } : {}),
  };
}

async function executeSingleLayer(
  layer: EstatePlannedLayer,
  levelIndex: number,
  concurrency: number,
  runTempDir: string | undefined,
  upstreamManifest: WorldManifest | undefined,
  upstreamManifestPath: string | undefined,
  priorFailed: boolean,
  locks: ResourceLocks,
  options: ExecuteEstateCertPlanOptions,
): Promise<{ Receipt: EstateLayerReceipt; Passed: boolean; Failed: boolean; ManifestError?: string }> {
  const stepResults: EstateStepResult[] = [];
  let layerFailed = false;
  let layerPassed = layer.Steps.length > 0;
  let manifestError: string | undefined;
  let layerManifestFilePath = upstreamManifestPath;
  let layerManifestPrepared = false;
  const context: EstateStepExecutionContext = {
    LevelIndex: levelIndex,
    Concurrency: concurrency,
    UpstreamManifest: upstreamManifest,
  };

  for (const step of layer.Steps) {
    if (options.DryRun) {
      stepResults.push(makeStepResult(step, 'planned', 0));
      continue;
    }

    if (!options.StepRunner) {
      layerFailed = true;
      layerPassed = false;
      stepResults.push(makeStepResult(step, 'skipped', 0, 'No StepRunner configured for non-dry-run execution'));
      continue;
    }

    if (priorFailed || layerFailed) {
      layerPassed = false;
      stepResults.push(makeStepResult(step, 'skipped', 0, manifestError ?? 'Skipped due to earlier failure'));
      continue;
    }

    if (runTempDir && !layerManifestPrepared) {
      try {
        layerManifestFilePath = await prepareLayerManifestFile(
          layer,
          runTempDir,
          upstreamManifest,
          upstreamManifestPath,
          options.LayerManifestPaths,
        );
        layerManifestPrepared = true;
      } catch (error) {
        manifestError = error instanceof Error ? error.message : String(error);
        layerFailed = true;
        layerPassed = false;
        stepResults.push(makeStepResult(step, 'failed', 0, manifestError));
        continue;
      }
    }

    try {
      const preparedStep = await attachManifestFileEnv(step, layerManifestFilePath, runTempDir);
      const stepRunner = options.StepRunner;
      const res = await runWithResourceLock(preparedStep, locks, () =>
        stepRunner(preparedStep, context),
      );
      if (res.Status !== 'passed') {
        layerPassed = false;
        if (res.Status === 'failed') {
          layerFailed = true;
        }
        stepResults.push(makeStepResult(step, res.Status, res.DurationMs, res.ErrorMessage));
      } else if (step.Kind === 'world-seed') {
        // Re-verify & re-compose per-layer manifest immediately after world-seed so mismatches fail the layer loudly
        const ownManifestPath = options.LayerManifestPaths?.[layer.AppSlug] ?? layer.WorldManifestPath;
        if (ownManifestPath && existsSync(ownManifestPath)) {
          await loadAndVerifyLayerManifest(ownManifestPath, layer);
        }
        layerManifestPrepared = false;
        stepResults.push(makeStepResult(step, res.Status, res.DurationMs, res.ErrorMessage));
      } else {
        stepResults.push(makeStepResult(step, res.Status, res.DurationMs, res.ErrorMessage));
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      manifestError = manifestError ?? (errMsg.includes('World manifest') ? errMsg : undefined);
      layerFailed = true;
      layerPassed = false;
      stepResults.push(makeStepResult(step, 'failed', 0, errMsg));
    }
  }

  return {
    Receipt: {
      AppSlug: layer.AppSlug,
      Layer: layer.Layer,
      GitSha: layer.GitSha,
      ...(layer.CleanTree !== undefined ? { CleanTree: layer.CleanTree } : {}),
      ...(layer.SuiteWaiverReason !== undefined ? { SuiteWaiverReason: layer.SuiteWaiverReason } : {}),
      ...(layer.SuiteNames && layer.SuiteNames.length > 0 ? { SuiteNames: [...layer.SuiteNames] } : {}),
      ...(layer.BenchmarkSuiteName ? { BenchmarkSuiteName: layer.BenchmarkSuiteName } : {}),
      ...(layer.RegressionSuiteName ? { RegressionSuiteName: layer.RegressionSuiteName } : {}),
      ...(layer.AiConfigurations && layer.AiConfigurations.length > 0
        ? { AiConfigurations: [...layer.AiConfigurations] }
        : {}),
      HasNewCommitsSincePriorEdge: layer.HasNewCommitsSincePriorEdge,
      ReleaseAction: layer.ReleaseAction,
      TestAction: layer.TestAction,
      Status: computeLayerStatus(options.DryRun, stepResults),
      StepResults: stepResults,
    },
    Passed: options.DryRun ? true : layerPassed && !layerFailed,
    Failed: layerFailed,
    ...(manifestError ? { ManifestError: manifestError } : {}),
  };
}

async function composeLevelManifestBarrier(
  plan: EstateCertPlan,
  levelLayers: readonly EstatePlannedLayer[],
  upstreamManifest: WorldManifest | undefined,
  layerManifestPaths: Readonly<Record<string, string>> | undefined,
  manifestOutPath: string,
): Promise<WorldManifest> {
  const manifests: WorldManifest[] = upstreamManifest ? [upstreamManifest] : [];
  for (const layer of levelLayers) {
    const manifestPath = layerManifestPaths?.[layer.AppSlug] ?? layer.WorldManifestPath;
    manifests.push(
      manifestPath
        ? await loadAndVerifyLayerManifest(manifestPath, layer)
        : buildEmptyLayerManifest(plan, layer),
    );
  }
  const composed = ComposeWorldManifests(manifests);
  await WriteWorldManifestFile(manifestOutPath, composed);
  return composed;
}

/**
 * Executes an {@link EstateCertPlan} by true topological level with bounded parallelism
 * (`Promise.all` up to `Concurrency` within each level) and strict level barriers.
 *
 * Provisioning invariant:
 * - Unless `--skip-provision` is passed (`ProvisioningSkipped: true`), each layer runs canonical
 *   provisioning stages from the host root (`migrate` with per-dialect `<migrationsDir>-pg`
 *   resolution on PostgreSQL, `sync-push`, `codegen --skipfiles --skip-commands --no-ai`, `app-install`, `rls-reconcile`).
 * - App layers without a `migrate` step always run `app-install` before `sync-push`.
 * - With `--isolate-dbs` (or explicit per-layer `DbDatabase` / `PG_DATABASE` differing from
 *   `core-mj`), non-core layers replay the upstream bootstrap chain into their isolated DB first.
 *
 * Resource isolation invariant:
 * - `ui-regression` steps are always serialized across layers because
 *   `docker/regression/docker-compose.test.yml` uses the fixed project name `mj-regression`
 *   and fixed host ports `11433`, `14000`, and `4200`.
 * - Host-root-writing provisioning steps (`sync-push`, `codegen`, `rls-reconcile`, `app-install`)
 *   are always serialized on a dedicated host-root mutex IN ADDITION to the per-DB lock
 *   (DB outer, HostRoot inner) so concurrent same-level layers on distinct databases never mutate
 *   host `package.json`, lockfile, `mj.config.cjs`, `angular.json`, generated/synced artifacts, or
 *   RLS state simultaneously.
 * - DB-mutating steps (`migrate`, `sync-push`, `codegen`, `app-install`, `rls-reconcile`,
 *   `world-seed`, `integration-tests`, `benchmark`) serialize per
 *   `(DB_PLATFORM, host, port, DB_DATABASE)` target; `migrate`, `world-seed`,
 *   `integration-tests`, and `benchmark` run in parallel across concurrent same-level layers
 *   configured with distinct `DbDatabase` / `DB_DATABASE` targets.
 *
 * Manifest invariant:
 * - Always writes the composed upstream manifest to a real file (using a run-scoped temp path
 *   when `ManifestOutPath` is omitted), deletes any pre-existing `ManifestOutPath` at the start
 *   of a live run, and composes each layer's own manifest with upstream into a per-layer file
 *   so downstream steps always receive both upstream and own keys via `WORLD_MANIFEST_PATH`.
 *
 * Certification invariant: `OverallStatus` is `'passed'` ONLY when every planned layer and step
 * actually executed and returned `'passed'`. Any `'skipped'` step or zero-step layer in
 * non-dry-run mode marks the run `'failed'` and skips all downstream levels.
 */
export async function ExecuteEstateCertPlan(
  plan: EstateCertPlan,
  options: ExecuteEstateCertPlanOptions,
): Promise<EstateCertReceipt> {
  const concurrency = ParseConcurrency(options.Concurrency ?? plan.Concurrency ?? DEFAULT_ESTATE_CONCURRENCY);
  const levels: EstatePlannedLayer[][] = plan.Levels && plan.Levels.length > 0
    ? plan.Levels
    : (plan.Layers.length > 0 ? plan.Layers.map((layer) => [layer]) : []);

  const layerReceipts: EstateLayerReceipt[] = [];
  let failed = false;
  let allStepsPassed = plan.Layers.length > 0;
  let manifestError: string | undefined;
  let composedUpstreamManifest: WorldManifest | undefined;
  let upstreamManifestPath: string | undefined;
  let runTempDir: string | undefined;
  const locks = createResourceLocks(options.BaseEnv ?? process.env);

  const collisionError = await findManifestOutInputCollision(plan, options);
  if (collisionError) {
    const failedReceipt = BuildEstateCertReceipt(
      plan,
      [],
      computeUiRegressionStatus([], options.DryRun),
      'failed',
      collisionError,
      undefined,
      options.DryRun,
      options.ReleaseManifestHash,
    );
    if (options.ReceiptOutPath) {
      await writeJsonFile(options.ReceiptOutPath, failedReceipt);
    }
    return failedReceipt;
  }

  if (!options.DryRun && options.ManifestOutPath) {
    // Clear any stale manifest from an earlier run so a failed run never leaves stale UUIDs behind
    await rm(options.ManifestOutPath, { force: true });
  }

  try {
    if (!options.DryRun) {
      runTempDir = await mkdtemp(join(tmpdir(), 'mj-estate-manifest-'));
    }
    const effectiveManifestOutPath = options.ManifestOutPath ?? (runTempDir ? join(runTempDir, 'world-manifest.json') : undefined);

    for (let levelIndex = 0; levelIndex < levels.length; levelIndex += 1) {
      const levelLayers = levels[levelIndex];
      const outcomes = await runWithConcurrency(levelLayers, concurrency, (layer) =>
        executeSingleLayer(
          layer,
          levelIndex,
          concurrency,
          runTempDir,
          composedUpstreamManifest,
          upstreamManifestPath,
          failed,
          locks,
          options,
        ),
      );

      let levelFailed = false;
      let levelPassed = true;
      for (const outcome of outcomes) {
        layerReceipts.push(outcome.Receipt);
        if (outcome.ManifestError && !manifestError) {
          manifestError = outcome.ManifestError;
        }
        if (outcome.Failed) {
          levelFailed = true;
        }
        if (!outcome.Passed) {
          levelPassed = false;
        }
      }

      if (levelFailed || (!options.DryRun && !levelPassed)) {
        failed = true;
      }
      if (!levelPassed) {
        allStepsPassed = false;
      }

      // Strict level barrier: compose and persist upstream WorldManifest BEFORE starting downstream level
      if (!options.DryRun && !failed && levelPassed && effectiveManifestOutPath) {
        try {
          composedUpstreamManifest = await composeLevelManifestBarrier(
            plan,
            levelLayers,
            composedUpstreamManifest,
            options.LayerManifestPaths,
            effectiveManifestOutPath,
          );
          upstreamManifestPath = effectiveManifestOutPath;
        } catch (error) {
          manifestError = error instanceof Error ? error.message : String(error);
          failed = true;
          allStepsPassed = false;
        }
      }
    }
  } finally {
    if (runTempDir) {
      await rm(runTempDir, { recursive: true, force: true });
    }
  }

  let overallStatus: EstateCertReceipt['OverallStatus'] = options.DryRun
    ? 'planned'
    : (allStepsPassed && !failed ? 'passed' : 'failed');

  if (options.DryRun && options.ManifestOutPath) {
    try {
      const manifest = await composeManifestFromPlan(plan, options.LayerManifestPaths, true);
      if (manifest) {
        await WriteWorldManifestFile(options.ManifestOutPath, manifest);
      } else {
        process.stderr.write(
          `Note: Skipping world-manifest write to '${options.ManifestOutPath}' during --dry-run because no layer manifests exist yet (world-seed steps have not executed).\n`,
        );
      }
    } catch (error) {
      manifestError = error instanceof Error ? error.message : String(error);
      overallStatus = 'failed';
    }
  } else if (!options.DryRun && options.ManifestOutPath && composedUpstreamManifest) {
    try {
      await WriteWorldManifestFile(options.ManifestOutPath, composedUpstreamManifest);
    } catch (error) {
      manifestError = manifestError ?? (error instanceof Error ? error.message : String(error));
      overallStatus = 'failed';
    }
  }

  const receipt = BuildEstateCertReceipt(
    plan,
    layerReceipts,
    computeUiRegressionStatus(layerReceipts, options.DryRun),
    overallStatus,
    manifestError,
    undefined,
    options.DryRun,
    options.ReleaseManifestHash,
  );
  if (options.ReceiptOutPath) {
    await writeJsonFile(options.ReceiptOutPath, receipt);
  }
  return receipt;
}
