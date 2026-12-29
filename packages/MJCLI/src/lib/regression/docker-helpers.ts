/**
 * Shared helpers for `mj test regression *` subcommands.
 *
 * The CLI commands themselves are thin oclif wrappers — they just spawn
 * `docker compose` / `bash` with the right flags. All the wiring (path
 * resolution, profile selection, error reporting) lives here so the same
 * conventions apply across every subcommand.
 */
import { spawn, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const REGRESSION_DIR = 'docker/regression';
export const COMPOSE_FILE = `${REGRESSION_DIR}/docker-compose.test.yml`;
export const BACPAC_OVERLAY = `${REGRESSION_DIR}/docker-compose.bacpac.yml`;
export const STANDALONE_COMPOSE = `${REGRESSION_DIR}/docker-compose.standalone.yml`;
export const BACPAC_STANDALONE_COMPOSE = `${REGRESSION_DIR}/docker-compose.bacpac-standalone.yml`;

/**
 * Package root of @memberjunction/cli (resolved from this compiled module at
 * dist/lib/regression/docker-helpers.js → up 3). Used to locate compose assets
 * bundled into the published package for external (no-monorepo) use.
 */
const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * Resolve a standalone compose file. Prefers the monorepo copy (cwd-relative
 * `docker/regression/<name>`); falls back to the copy bundled into this CLI
 * package at build time (`<pkg>/regression-compose/<name>`) so external users
 * who only `npm i -g @memberjunction/cli` still have it. Returns the first path
 * that exists, or the bundled path (so the caller can surface a clear error).
 */
export function ResolveStandaloneCompose(monorepoRelPath: string): string {
  const monorepo = path.resolve(monorepoRelPath);
  if (existsSync(monorepo)) return monorepo;
  const bundled = path.join(PKG_ROOT, 'regression-compose', path.basename(monorepoRelPath));
  return existsSync(bundled) ? bundled : monorepo;
}

/** @deprecated Use {@link ResolveStandaloneCompose}. */
export function resolveStandaloneCompose(monorepoRelPath: string): string {
  return ResolveStandaloneCompose(monorepoRelPath);
}
export const ENV_FILE = `${REGRESSION_DIR}/.env.test`;
export const TARGETS_DIR = `${REGRESSION_DIR}/targets`;
export const LOAD_TARGET_SCRIPT = `${REGRESSION_DIR}/scripts/load-target-profile.cjs`;
export const GEN_FORMS_SCRIPT = `${REGRESSION_DIR}/gen-forms.sh`;
export const RESULTS_DIR = `${REGRESSION_DIR}/test-results`;
export const INLINE_REPORT_SCRIPT = `${REGRESSION_DIR}/scripts/inline-report.cjs`;

/**
 * The pinned runner image tag used when `init` (and future external invocations)
 * shell out to `docker run memberjunction/agentic-test-runner …`. Kept here so
 * a single bump updates every CLI command that consumes the image. The
 * version is pinned to the most recent release that includes Phase 8.
 */
export const AGENTIC_TEST_RUNNER_IMAGE = 'memberjunction/agentic-test-runner:latest';

/**
 * Verify the current working directory is the MJ monorepo root. If it isn't,
 * print a helpful message and exit. Phase 4 still requires the user to be in
 * the monorepo; Phase 8 will publish the docker image and lift this guard.
 */
export function RequireMonorepoRoot(): void {
  if (!existsSync(COMPOSE_FILE)) {
    process.stderr.write(
      `✗ Expected to find ${COMPOSE_FILE} relative to the current directory.\n` +
        `  'mj test regression *' commands must be run from the MemberJunction\n` +
        `  monorepo root. (Phase 8 will lift this requirement by publishing the\n` +
        `  test-runner image; for now, cd into the MJ repo first.)\n`,
    );
    process.exit(1);
  }
}

/** @deprecated Use {@link RequireMonorepoRoot}. */
export function requireMonorepoRoot(): void {
  return RequireMonorepoRoot();
}

/**
 * Soft check — returns true when there's an MJ monorepo at-or-above cwd.
 * Used by commands (compare, up, export, remote) to pick monorepo-relative
 * paths over external/published-image paths. Unlike `requireMonorepoRoot()`,
 * this does NOT exit on failure.
 *
 * The sentinel is the regression base compose file: it lives in every
 * monorepo checkout and is never present in an external `npm i -g` install.
 */
export function IsInsideMonorepo(startDir: string = process.cwd()): boolean {
  let dir = path.resolve(startDir);
  const root = path.parse(dir).root;
  while (dir !== root) {
    if (existsSync(path.join(dir, COMPOSE_FILE))) return true;
    dir = path.dirname(dir);
  }
  return false;
}

/** @deprecated Use {@link IsInsideMonorepo}. */
export function isInsideMonorepo(startDir: string = process.cwd()): boolean {
  return IsInsideMonorepo(startDir);
}

/** Returns true when `<cwd>/<ENV_FILE>` exists (e.g. user copied .env.test.example). */
export function EnvFileExists(): boolean {
  return existsSync(ENV_FILE);
}

/** @deprecated Use {@link EnvFileExists}. */
export function envFileExists(): boolean {
  return EnvFileExists();
}

/**
 * Spawn a child process inheriting stdio. Resolves with the exit code.
 * The promise NEVER rejects on a non-zero exit code — callers inspect the
 * resolved number and propagate it to the user.
 */
export function SpawnInherit(
  command: string,
  args: string[],
  options: SpawnOptions = {},
): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
      ...options,
    });
    child.on('exit', (code) => resolve(code ?? 1));
    child.on('error', (err) => {
      process.stderr.write(`✗ failed to spawn ${command}: ${err.message}\n`);
      resolve(1);
    });
  });
}

/** @deprecated Use {@link SpawnInherit}. */
export function spawnInherit(
  command: string,
  args: string[],
  options: SpawnOptions = {},
): Promise<number> {
  return SpawnInherit(command, args, options);
}

/**
 * Capture stdout from a child process (stderr inherited so errors surface).
 * Resolves with { code, stdout }. Used by the remote subcommand to read the
 * target-profile loader's JSON output without printing it to the user.
 */
export function SpawnCapture(
  command: string,
  args: string[],
  options: SpawnOptions = {},
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: ['inherit', 'pipe', 'inherit'],
      ...options,
    });
    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.on('exit', (code) => resolve({ code: code ?? 1, stdout }));
    child.on('error', (err) => {
      process.stderr.write(`✗ failed to spawn ${command}: ${err.message}\n`);
      resolve({ code: 1, stdout: '' });
    });
  });
}

/** @deprecated Use {@link SpawnCapture}. */
export function spawnCapture(
  command: string,
  args: string[],
  options: SpawnOptions = {},
): Promise<{ code: number; stdout: string }> {
  return SpawnCapture(command, args, options);
}

/**
 * Build the base `docker compose -f <file> --env-file <file>` argument list.
 * Optionally prepends a profile and additional overlay files (Mode D).
 *
 * Overlays are passed as additional `-f` flags AFTER the base compose file —
 * compose merges them in order, so later overlays override earlier ones.
 * Relative paths inside an overlay resolve against the FIRST `-f` file's
 * directory (the base compose file at `docker/regression/`), NOT against the
 * overlay's own location.
 */
export function DockerComposeArgs(
  profile?: string,
  extra: string[] = [],
  overlays: string[] = [],
): string[] {
  const args = ['compose', '-f', COMPOSE_FILE];
  for (const overlay of overlays) {
    args.push('-f', overlay);
  }
  if (EnvFileExists()) {
    args.push('--env-file', ENV_FILE);
  }
  if (profile) {
    args.push('--profile', profile);
  }
  return args.concat(extra);
}

/** Injectable process runner for {@link RunComposeWaitFor} (mocked in unit tests). */
export interface ComposeWaitForRunner {
  Run: (command: string, args: string[], options: SpawnOptions) => Promise<number>;
  Capture: (command: string, args: string[], options: SpawnOptions) => Promise<{ code: number; stdout: string }>;
  StartLogs: (command: string, args: string[], options: SpawnOptions) => { Stop: () => void };
}

/** Signal and exit hooks for {@link RunComposeWaitFor} (defaults to `process`). */
export interface ComposeWaitForLifecycleHooks {
  On: (signal: 'SIGINT' | 'SIGTERM', listener: () => void) => void;
  Off: (signal: 'SIGINT' | 'SIGTERM', listener: () => void) => void;
  Exit: (code: number) => void;
}

const COMPOSE_SIGNAL_EXIT_CODES: Readonly<Record<'SIGINT' | 'SIGTERM', number>> = {
  SIGINT: 130, // POSIX 128 + SIGINT(2)
  SIGTERM: 143, // POSIX 128 + SIGTERM(15)
};

function createDefaultComposeWaitForHooks(): ComposeWaitForLifecycleHooks {
  return {
    On: (signal, listener) => {
      process.on(signal, listener);
    },
    Off: (signal, listener) => {
      process.off(signal, listener);
    },
    Exit: (code) => {
      process.exit(code);
    },
  };
}

function createDefaultComposeWaitForRunner(): ComposeWaitForRunner {
  return {
    Run: (command, args, options) => SpawnInherit(command, args, options),
    Capture: (command, args, options) => SpawnCapture(command, args, options),
    StartLogs: (command, args, options) => {
      const child = spawn(command, args, { stdio: 'inherit', ...options });
      child.on('error', (err) => {
        process.stderr.write(`⚠ failed to stream logs (${command}): ${err.message}\n`);
      });
      return {
        Stop: () => {
          try {
            if (!child.killed) {
              child.kill('SIGTERM');
            }
          } catch {
            // Process may already have exited.
          }
        },
      };
    },
  };
}

async function dumpComposeLogs(
  runner: ComposeWaitForRunner,
  baseComposeArgs: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const logsCode = await runner.Run('docker', [...baseComposeArgs, 'logs', '--no-color'], { env });
  if (logsCode !== 0) {
    process.stderr.write(`⚠ docker compose logs --no-color exited with code ${logsCode}\n`);
  }
}

function registerComposeSignalHandlers(
  hooks: ComposeWaitForLifecycleHooks,
  onInterrupt: (signal: 'SIGINT' | 'SIGTERM') => void,
): () => void {
  const signals: readonly ('SIGINT' | 'SIGTERM')[] = ['SIGINT', 'SIGTERM'];
  const listeners = new Map<'SIGINT' | 'SIGTERM', () => void>();
  const cleanup = (): void => {
    for (const [sig, listener] of listeners) {
      hooks.Off(sig, listener);
    }
    listeners.clear();
  };
  for (const sig of signals) {
    const listener = (): void => {
      cleanup();
      onInterrupt(sig);
    };
    listeners.set(sig, listener);
    hooks.On(sig, listener);
  }
  return cleanup;
}

/**
 * Run a compose stack using the `down -v` → `up -d` → `logs -f` → `wait <service>` → `down -v`
 * pattern recommended by `docker/regression/LIMITATIONS.md §5.1` so one-shot init containers
 * (`db-setup`) never abort the stack before `<service>` runs.
 */
export async function RunComposeWaitFor(
  baseComposeArgs: readonly string[],
  service: string,
  env: NodeJS.ProcessEnv,
  runner: ComposeWaitForRunner = createDefaultComposeWaitForRunner(),
  hooks: ComposeWaitForLifecycleHooks = createDefaultComposeWaitForHooks(),
): Promise<number> {
  const preDownCode = await runner.Run('docker', [...baseComposeArgs, 'down', '-v'], { env });
  if (preDownCode !== 0) {
    return preDownCode;
  }

  let exitCode = 1;
  let interrupted = false;
  let logsHandle: { Stop: () => void } | undefined;
  let teardownPromise: Promise<void> | undefined;

  const runTeardown = (): Promise<void> => {
    if (!teardownPromise) {
      logsHandle?.Stop();
      teardownPromise = runner.Run('docker', [...baseComposeArgs, 'down', '-v'], { env }).then((downCode) => {
        if (downCode !== 0) {
          process.stderr.write(`⚠ docker compose down -v exited with code ${downCode}\n`);
        }
      });
    }
    return teardownPromise;
  };

  const cleanupSignals = registerComposeSignalHandlers(hooks, (signal) => {
    interrupted = true;
    void runTeardown().finally(() => {
      hooks.Exit(COMPOSE_SIGNAL_EXIT_CODES[signal]);
    });
  });

  try {
    const upCode = await runner.Run('docker', [...baseComposeArgs, 'up', '-d'], { env });
    if (interrupted) {
      return exitCode;
    }
    if (upCode !== 0) {
      await dumpComposeLogs(runner, baseComposeArgs, env);
      exitCode = upCode;
      return exitCode;
    }

    const psResult = await runner.Capture(
      'docker',
      [...baseComposeArgs, 'ps', '-a', '-q', service],
      { env },
    );
    if (interrupted) {
      return exitCode;
    }
    if (psResult.code !== 0 || psResult.stdout.trim().length === 0) {
      process.stderr.write(`✗ Service '${service}' was never created or started.\n`);
      await dumpComposeLogs(runner, baseComposeArgs, env);
      exitCode = 1;
      return exitCode;
    }

    logsHandle = runner.StartLogs(
      'docker',
      [...baseComposeArgs, 'logs', '-f', '--no-color'],
      { env },
    );

    exitCode = await runner.Run('docker', [...baseComposeArgs, 'wait', service], { env });
    return exitCode;
  } finally {
    cleanupSignals();
    await runTeardown();
  }
}

/** @deprecated Use {@link DockerComposeArgs}. */
export function dockerComposeArgs(
  profile?: string,
  extra: string[] = [],
  overlays: string[] = [],
): string[] {
  return DockerComposeArgs(profile, extra, overlays);
}

/**
 * Resolve a target-profile argument to an absolute path. Accepts:
 *   - "staging-mj"                  → docker/regression/targets/staging-mj.target.json
 *   - "staging-mj.target.json"      → docker/regression/targets/staging-mj.target.json
 *   - "./my/elsewhere.target.json"  → ./my/elsewhere.target.json (passthrough)
 *   - absolute path                 → unchanged
 */
export function ResolveTargetPath(input: string): string {
  if (path.isAbsolute(input)) return input;
  if (input.includes('/')) return path.resolve(input);
  const withSuffix = input.endsWith('.target.json') ? input : `${input}.target.json`;
  return path.resolve(TARGETS_DIR, withSuffix);
}

/** @deprecated Use {@link ResolveTargetPath}. */
export function resolveTargetPath(input: string): string {
  return ResolveTargetPath(input);
}

/**
 * Build a `docker run …` argument list for the published image (external,
 * no-monorepo path). Mounts are [hostPath, containerPath] pairs; envFile is
 * injected with `--env-file`; `host.docker.internal` is always mapped so a DB
 * published on the host is reachable on Linux too.
 */
export function DockerRunArgs(
  image: string,
  subArgs: string[],
  opts: { mounts?: Array<[string, string]>; envFile?: string } = {},
): string[] {
  const args = ['run', '--rm', '--add-host', 'host.docker.internal:host-gateway'];
  if (opts.envFile && existsSync(opts.envFile)) {
    args.push('--env-file', opts.envFile);
  }
  for (const [hostPath, containerPath] of opts.mounts ?? []) {
    args.push('-v', `${hostPath}:${containerPath}`);
  }
  args.push(image, ...subArgs);
  return args;
}

/** @deprecated Use {@link DockerRunArgs}. */
export function dockerRunArgs(
  image: string,
  subArgs: string[],
  opts: { mounts?: Array<[string, string]>; envFile?: string } = {},
): string[] {
  return DockerRunArgs(image, subArgs, opts);
}
