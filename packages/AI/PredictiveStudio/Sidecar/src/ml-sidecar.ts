import { ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MonitoringResultSchemas,
  ProfileContract,
  TrainerContract,
  type JsonValue,
  type MonitorCalibrateRequest,
  type MonitorCalibrateResponse,
  type MonitorDriftRequest,
  type MonitorDriftResponse,
  type PredictRequest,
  type PredictResponse,
  type ProfileRequest,
  type ProfileResponse,
  type TrainerRequest,
  type TrainerResult,
} from '@memberjunction/predictive-studio-core';

import type {
  QuantOptimizeRequest,
  QuantOptimizeResponse,
  QuantReverseStressRequest,
  QuantReverseStressResponse,
  QuantSobolMarginal,
  QuantSobolRequest,
  QuantSobolResponse,
} from './quant-types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Health-check response shape returned by the sidecar's `GET /health` endpoint.
 */
export interface SidecarHealthResponse {
  /** Liveness/readiness status reported by the sidecar (e.g. `ok`). */
  status: string;
  /** Registered algorithm driver keys (present in the managed Python service). */
  algorithms?: string[];
  /** Warm model-cache depth (present in the managed Python service). */
  cached_models?: number;
}

/** Result of {@link MLSidecar.Readiness} — never starts the sidecar. */
export type SidecarReadiness =
  | { readonly Ready: true }
  | { readonly Ready: false; readonly Detail: string };

/**
 * Constructor options for {@link MLSidecar}.
 */
export interface MLSidecarOptions {
  /**
   * Base URL of an already-running sidecar (e.g. `http://localhost:8000`). When
   * provided — or when `PREDICTIVE_STUDIO_SIDECAR_URL` is set — the client runs
   * in **remote mode**: it connects only and never spawns a child process.
   */
  url?: string;
  /**
   * Path to the Python executable used in **managed mode**. Defaults to
   * `PREDICTIVE_STUDIO_PYTHON` when set, then the package's bundled venv python
   * (`…/Sidecar/.venv/bin/python`) when present, otherwise `python3`.
   */
  pythonPath?: string;
  /**
   * Port the managed service listens on (default `0`: the OS assigns an ephemeral port). A fixed port lets a restarted
   * sidecar answer on the URL its remote clients already hold. Ignored in remote mode.
   */
  port?: number;
  /** Startup timeout in ms (default: 30000). */
  startupTimeoutMs?: number;
  /** Per-request timeout in ms (default: 300000 — training can be slow). */
  requestTimeoutMs?: number;
}

/**
 * Error thrown when the sidecar responds with a non-2xx status. Carries the HTTP
 * status code and the raw response body so callers can inspect or surface the
 * sidecar's error detail.
 */
export class SidecarError extends Error {
  /** HTTP status code returned by the sidecar. */
  public readonly Status: number;
  /** Raw response body text (may be JSON or plain text). */
  public readonly Body: string;

  constructor(status: number, body: string, message?: string) {
    super(message ?? `Sidecar request failed with status ${status}: ${body}`);
    this.name = 'SidecarError';
    this.Status = status;
    this.Body = body;
  }
}

/**
 * Error thrown before HTTP serialization when a `/quant/*` request contains a non-finite
 * number (such as `NaN` or `Infinity`) that `JSON.stringify` would silently coerce to `null`.
 */
export class QuantRequestValidationError extends Error {
  /** Dotted/indexed path of the invalid request field. */
  public readonly Field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'QuantRequestValidationError';
    this.Field = field;
  }
}

function assertFiniteQuantNumber(value: number, field: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new QuantRequestValidationError(
      field,
      `Invalid quant request field "${field}": expected a finite number, got ${String(value)}.`
    );
  }
}

function assertFiniteOptionalQuantNumber(value: number | undefined, field: string): void {
  if (value !== undefined) {
    assertFiniteQuantNumber(value, field);
  }
}

function assertFiniteQuantVector(values: readonly number[], field: string): void {
  for (let i = 0; i < values.length; i++) {
    assertFiniteQuantNumber(values[i], `${field}[${i}]`);
  }
}

function assertFiniteQuantMatrix(rows: readonly (readonly number[])[], field: string): void {
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      assertFiniteQuantNumber(row[c], `${field}[${r}][${c}]`);
    }
  }
}

function validateQuantOptimizeRequest(req: QuantOptimizeRequest): void {
  assertFiniteQuantVector(req.objective, 'objective');
  if (req.bounds !== undefined) {
    for (let i = 0; i < req.bounds.length; i++) {
      const [lower, upper] = req.bounds[i];
      if (lower !== null) assertFiniteQuantNumber(lower, `bounds[${i}][0]`);
      if (upper !== null) assertFiniteQuantNumber(upper, `bounds[${i}][1]`);
    }
  }
  if (req.A_ub !== undefined) assertFiniteQuantMatrix(req.A_ub, 'A_ub');
  if (req.b_ub !== undefined) assertFiniteQuantVector(req.b_ub, 'b_ub');
  if (req.A_eq !== undefined) assertFiniteQuantMatrix(req.A_eq, 'A_eq');
  if (req.b_eq !== undefined) assertFiniteQuantVector(req.b_eq, 'b_eq');
  assertFiniteOptionalQuantNumber(req.mip_rel_gap, 'mip_rel_gap');
  assertFiniteOptionalQuantNumber(req.time_limit, 'time_limit');
}

function validateQuantReverseStressRequest(req: QuantReverseStressRequest): void {
  assertFiniteQuantVector(req.base_weekly_cash, 'base_weekly_cash');
  assertFiniteQuantNumber(req.cash_floor, 'cash_floor');
  if (req.floor_by_week != null) assertFiniteQuantVector(req.floor_by_week, 'floor_by_week');
  if (req.correlation_matrix != null) assertFiniteQuantMatrix(req.correlation_matrix, 'correlation_matrix');
  assertFiniteOptionalQuantNumber(req.target_breach_amount, 'target_breach_amount');
  req.drivers.forEach((driver, index) => {
    const prefix = `drivers[${index}]`;
    assertFiniteOptionalQuantNumber(driver.mean, `${prefix}.mean`);
    assertFiniteQuantNumber(driver.std, `${prefix}.std`);
    assertFiniteQuantNumber(driver.min_delta, `${prefix}.min_delta`);
    assertFiniteQuantNumber(driver.max_delta, `${prefix}.max_delta`);
    assertFiniteQuantVector(driver.weekly_cash_impact, `${prefix}.weekly_cash_impact`);
    if (driver.quadratic_cash_impact != null) {
      assertFiniteQuantVector(driver.quadratic_cash_impact, `${prefix}.quadratic_cash_impact`);
    }
  });
}

function validateQuantSobolMarginal(marginal: QuantSobolMarginal, index: number): void {
  const prefix = `marginals[${index}]`;
  switch (marginal.kind) {
    case 'uniform':
      assertFiniteOptionalQuantNumber(marginal.low, `${prefix}.low`);
      assertFiniteOptionalQuantNumber(marginal.high, `${prefix}.high`);
      return;
    case 'normal':
      assertFiniteOptionalQuantNumber(marginal.mean, `${prefix}.mean`);
      assertFiniteOptionalQuantNumber(marginal.std, `${prefix}.std`);
      return;
    case 'lognormal':
      assertFiniteOptionalQuantNumber(marginal.mu, `${prefix}.mu`);
      assertFiniteOptionalQuantNumber(marginal.sigma, `${prefix}.sigma`);
      return;
    case 'triangular':
      assertFiniteQuantNumber(marginal.low, `${prefix}.low`);
      assertFiniteQuantNumber(marginal.mode, `${prefix}.mode`);
      assertFiniteQuantNumber(marginal.high, `${prefix}.high`);
      return;
  }
}

function validateQuantSobolRequest(req: QuantSobolRequest): void {
  assertFiniteQuantNumber(req.dimension, 'dimension');
  assertFiniteQuantNumber(req.num_samples, 'num_samples');
  assertFiniteOptionalQuantNumber(req.seed, 'seed');
  if (req.correlation_matrix !== undefined) {
    assertFiniteQuantMatrix(req.correlation_matrix, 'correlation_matrix');
  }
  if (req.marginals !== undefined) {
    for (let i = 0; i < req.marginals.length; i++) {
      validateQuantSobolMarginal(req.marginals[i], i);
    }
  }
}

/**
 * Error thrown when the sidecar answers `POST /trainer` with 2xx but the body is not a {@link TrainerResult} (a
 * sidecar of another version, or a wrong host behind the configured URL). Sending the same request again gets the
 * same answer, so it is not a transport failure and callers do not retry it.
 */
export class TrainerResultMalformedError extends Error {
  /** One problem per mismatch with the contract (`<path>: <message>`). */
  public readonly Problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`The sidecar's /trainer answer is not a TrainerResult: ${problems.join('; ')}`);
    this.name = 'TrainerResultMalformedError';
    this.Problems = problems;
  }
}

/** The sidecar's `/profile` answered 2xx with a body that is not a {@link ProfileResponse} (PR 5, A4). */
export class ProfileResponseMalformedError extends Error {
  /** One problem per mismatch with the contract. */
  public readonly Problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`The sidecar's /profile answer is not a ProfileResponse: ${problems.join('; ')}`);
    this.name = 'ProfileResponseMalformedError';
    this.Problems = problems;
  }
}

/** The sidecar's `/monitor/drift` answered 2xx with a body that is not a {@link MonitorDriftResponse}. */
export class MonitorDriftResponseMalformedError extends Error {
  /** One problem per mismatch with the contract (`<path>: <message>`). */
  public readonly Problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`The sidecar's /monitor/drift answer is not a MonitorDriftResponse: ${problems.join('; ')}`);
    this.name = 'MonitorDriftResponseMalformedError';
    this.Problems = problems;
  }
}

/**
 * Resolve the Python launcher (`server.py`) path.
 * When running from dist/ the path is ../src/python/server.py
 * When running from src/ (e.g. vitest) the path is ./python/server.py
 */
function resolveServerPath(): string {
  const candidates = [
    path.resolve(__dirname, '..', 'src', 'python', 'server.py'), // from dist/
    path.resolve(__dirname, 'python', 'server.py'),               // from src/ (vitest)
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0]; // fallback; fails at spawn time with a clear error
}

/**
 * Resolve the bundled venv python created by `npm run setup:python`, if it
 * exists. Both dist/ and src/ run from `…/Sidecar/{dist|src}/...`, so the venv
 * sits two directories up from this file's parent.
 */
function resolveBundledPython(): string | null {
  const candidates = [
    path.resolve(__dirname, '..', '..', '.venv', 'bin', 'python'), // from dist/ml-sidecar.js or src/ml-sidecar.ts
    path.resolve(__dirname, '..', '.venv', 'bin', 'python'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

const DEFAULT_SERVER_PATH = resolveServerPath();

/**
 * Self-managing TypeScript client for the Predictive Studio Python ML sidecar.
 *
 * Two topologies, chosen automatically:
 *
 * - **Managed mode (default):** {@link Start} spawns the bundled FastAPI service
 *   (`src/python/server.py`) on 127.0.0.1 with an ephemeral port (or the `port` option), reads
 *   `PREDICTIVE_STUDIO_SIDECAR_PORT=<n>` from its stdout, polls `/health` until
 *   ready, and registers SIGINT/SIGTERM/exit cleanup. On macOS it injects
 *   `DYLD_LIBRARY_PATH=/opt/homebrew/opt/libomp/lib` so xgboost/lightgbm load.
 * - **Remote mode:** when a `url` option is given OR
 *   `PREDICTIVE_STUDIO_SIDECAR_URL` is set, it connects only — no child process
 *   is spawned — and {@link Start} just verifies `/health`.
 *
 * The request/response contract is owned by
 * `@memberjunction/predictive-studio-core`; this client adds no business logic.
 *
 * @example
 * ```ts
 * const s = new MLSidecar();
 * await s.Start();
 * const result = await s.RunTrainer(trainerRequest);
 * const predictions = await s.Predict(predictRequest);
 * await s.Stop();
 * ```
 */
export class MLSidecar {
  /**
   * Default per-request timeout (ms) — training can be slow. It is the declared timeout of a sidecar call whose protocol
   * declares none (G4.8): a stopped sidecar fails the call within it.
   */
  public static readonly DefaultRequestTimeoutMs = 300_000;
  /** How long a health probe ({@link Reachable}) waits: a live sidecar answers `/health` in milliseconds. */
  public static readonly HealthProbeTimeoutMs = 5_000;
  /** Default startup timeout (ms) for the managed Python process. */
  public static readonly DefaultStartupTimeoutMs = 30_000;
  /** Seconds the trainer transport waits beyond a run's own `timeoutSeconds` before giving up on the sidecar. */
  public static readonly TrainerTimeoutMarginSeconds = 60;
  /** Env var naming an explicit interpreter for the managed sidecar (and its test runners). */
  public static readonly PythonEnvVar = 'PREDICTIVE_STUDIO_PYTHON';

  /** Whether `python` names a file (it has a directory part) rather than a bare command resolved on PATH at spawn. */
  public static IsInterpreterPath(python: string): boolean {
    return python.includes('/') || python.includes('\\');
  }

  /**
   * Pick the managed sidecar's interpreter: the explicit `pythonPath` option, then `PREDICTIVE_STUDIO_PYTHON`,
   * then the package's bundled `.venv`, then `python3`. Blank strings count as absent at every step.
   */
  public static ResolvePython(explicit: string | undefined, env: NodeJS.ProcessEnv, bundled: string | null): string {
    return explicit?.trim() || env[MLSidecar.PythonEnvVar]?.trim() || bundled || 'python3';
  }

  private process: ChildProcess | null = null;
  private host = '127.0.0.1';
  private port: number | null = null;
  private readonly remoteUrl: string | null;
  private readonly explicitPythonPath?: string;
  private readonly pythonPath: string;
  private readonly serverPath: string;
  private readonly startupTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  /** The port passed to the managed service (`0`: ephemeral). */
  private readonly requestedPort: number;
  private stopping = false;
  /** Set once this client's managed process first came up; a sidecar never started has not "stopped" (F-031). */
  private hasStarted = false;
  private cleanupRegistered = false;
  /**
   * In-flight `spawnManaged()` promise, so concurrent `Start()` callers await the
   * SAME spawn instead of each racing `IsRunning` (false until the port is
   * announced) and forking a second Python process. Cleared once the spawn
   * settles (success or failure) so a subsequent `Start()` after a failed/stopped
   * sidecar spawns fresh rather than replaying a rejected promise.
   */
  private startPromise: Promise<void> | null = null;

  constructor(options?: MLSidecarOptions) {
    const url = options?.url ?? process.env.PREDICTIVE_STUDIO_SIDECAR_URL?.trim();
    // Only the URL's protocol, host and port are read (requestTarget), so trailing slashes need no trimming.
    this.remoteUrl = url && url.length > 0 ? url : null;

    this.explicitPythonPath = options?.pythonPath;
    this.pythonPath = MLSidecar.ResolvePython(options?.pythonPath, process.env, resolveBundledPython());
    this.serverPath = DEFAULT_SERVER_PATH;
    this.startupTimeoutMs = options?.startupTimeoutMs ?? MLSidecar.DefaultStartupTimeoutMs;
    this.requestTimeoutMs = options?.requestTimeoutMs ?? MLSidecar.DefaultRequestTimeoutMs;
    this.requestedPort = MLSidecar.ValidatePort(options?.port || 0);
  }

  /**
   * A port the managed service can be asked to listen on: an integer from 0 (ephemeral) to 65535.
   *
   * @throws Error naming the value when it is not such an integer
   */
  public static ValidatePort(port: number): number {
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`MLSidecar: port ${port} is not an integer from 0 (ephemeral) to 65535`);
    }
    return port;
  }

  /** Whether this client is in remote (connect-only) mode. */
  get IsRemote(): boolean {
    return this.remoteUrl !== null;
  }

  /** Whether the sidecar is reachable: remote always counts; managed needs a live child. */
  get IsRunning(): boolean {
    if (this.IsRemote) {
      return true;
    }
    return this.process !== null && this.port !== null && !this.stopping;
  }

  /** Whether this client's managed process ever came up (it may have exited since); false for a remote sidecar. */
  get HasStarted(): boolean {
    return this.hasStarted;
  }

  /** The managed Python process's pid, or null (remote / not started / exited). */
  get Pid(): number | null {
    return this.process?.pid ?? null; // `??`: a pid is never 0, but `process.pid` is `undefined` until the spawn succeeds
  }

  /**
   * Whether the sidecar answers `/health` within `timeoutMs`: false for a managed sidecar that is not running, and for a
   * remote or managed one that refuses, resets or does not answer in time. Never throws.
   */
  async Reachable(timeoutMs: number = MLSidecar.HealthProbeTimeoutMs): Promise<boolean> {
    if (!this.IsRunning) return false;
    try {
      await this.httpGet<SidecarHealthResponse>('/health', timeoutMs);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Checks whether the sidecar is ready without ever starting it:
   * - Remote mode (`IsRemote`): probes `/health` via {@link Reachable}.
   * - Managed mode already running (`IsRunning`): probes `/health` via {@link Reachable}.
   * - Managed mode before `Start()`: checks via {@link ResolvePython} whether `pythonPath`,
   *   `PREDICTIVE_STUDIO_PYTHON`, or the bundled `.venv` is present; an interpreter given as a path must exist.
   */
  public async Readiness(): Promise<SidecarReadiness> {
    if (this.IsRemote) {
      return (await this.Reachable())
        ? { Ready: true }
        : { Ready: false, Detail: `Remote ML sidecar at ${this.remoteUrl} is not reachable (check PREDICTIVE_STUDIO_SIDECAR_URL or start the sidecar service).` };
    }
    if (this.IsRunning) {
      return (await this.Reachable())
        ? { Ready: true }
        : { Ready: false, Detail: 'Managed ML sidecar is running but not responding on /health; restart it or check PREDICTIVE_STUDIO_PYTHON / npm run setup:python.' };
    }
    const bundled = resolveBundledPython();
    const hasExplicitOrEnv = Boolean(this.explicitPythonPath?.trim() || process.env[MLSidecar.PythonEnvVar]?.trim());
    const python = MLSidecar.ResolvePython(this.explicitPythonPath, process.env, bundled);
    if (python === 'python3' && !hasExplicitOrEnv) {
      return {
        Ready: false,
        Detail: 'Python ML sidecar is not set up: run `npm run setup:python` in @memberjunction/predictive-studio-sidecar, set PREDICTIVE_STUDIO_PYTHON, or set PREDICTIVE_STUDIO_SIDECAR_URL.',
      };
    }
    if (MLSidecar.IsInterpreterPath(python) && !existsSync(python)) {
      return {
        Ready: false,
        Detail: `The Python interpreter ${python} does not exist: fix PREDICTIVE_STUDIO_PYTHON (or the sidecar's pythonPath), run \`npm run setup:python\`, or set PREDICTIVE_STUDIO_SIDECAR_URL.`,
      };
    }
    return { Ready: true };
  }

  /** The port the managed Python service is listening on, or null (remote / not started). */
  get Port(): number | null {
    return this.port;
  }

  /**
   * Start the sidecar.
   * - Remote mode: verifies `/health` against the configured URL.
   * - Managed mode: spawns the Python service and resolves once it is ready.
   *
   * If already running, this is a no-op.
   */
  async Start(): Promise<void> {
    if (this.IsRemote) {
      await this.waitForReady();
      return;
    }
    if (this.IsRunning) {
      return;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    this.stopping = false;
    this.startPromise = this.spawnManaged().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async spawnManaged(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(this.pythonPath, [this.serverPath, String(this.requestedPort)], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: this.buildSpawnEnv(),
      });

      let stdoutBuffer = '';
      let stderrBuffer = '';
      let resolved = false;

      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          proc.kill('SIGKILL');
          reject(new Error(
            `predictive-studio-sidecar failed to start within ${this.startupTimeoutMs}ms. ` +
            `stderr: ${stderrBuffer.slice(0, 500)}`
          ));
        }
      }, this.startupTimeoutMs);

      proc.stdout!.on('data', (chunk: Buffer) => {
        stdoutBuffer += chunk.toString();
        const match = stdoutBuffer.match(/PREDICTIVE_STUDIO_SIDECAR_PORT=(\d+)/);
        if (match && !resolved) {
          resolved = true;
          clearTimeout(timeout);
          this.port = parseInt(match[1], 10);
          this.process = proc;
          this.hasStarted = true;
          this.registerCleanup();
          this.waitForReady()
            .then(() => resolve())
            .catch((err) => reject(err));
        }
      });

      proc.stderr!.on('data', (chunk: Buffer) => {
        stderrBuffer += chunk.toString();
      });

      proc.on('error', (err) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          reject(new Error(`Failed to spawn Python process: ${err.message}`));
        }
      });

      proc.on('exit', (code) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          reject(new Error(
            `Python process exited with code ${code} before becoming ready. ` +
            `stderr: ${stderrBuffer.slice(0, 500)}`
          ));
        }
        if (this.process === proc) {
          this.process = null;
          this.port = null;
        }
      });
    });
  }

  /**
   * Build the spawn environment. On macOS, append libomp to `DYLD_LIBRARY_PATH`
   * so xgboost/lightgbm's OpenMP runtime loads from the keg-only Homebrew install.
   */
  private buildSpawnEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (process.platform === 'darwin') {
      const libompPath = '/opt/homebrew/opt/libomp/lib';
      env.DYLD_LIBRARY_PATH = env.DYLD_LIBRARY_PATH
        ? `${libompPath}:${env.DYLD_LIBRARY_PATH}`
        : libompPath;
    }
    return env;
  }

  /**
   * Stop the managed Python service. Resolves once the process has exited. In
   * remote mode this is a no-op (the client never owned the process).
   */
  async Stop(): Promise<void> {
    if (!this.process) {
      return;
    }
    this.stopping = true;
    const proc = this.process;
    this.process = null;
    this.port = null;

    return new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        proc.kill('SIGKILL');
        resolve();
      }, 5000);

      proc.on('exit', () => {
        clearTimeout(timeout);
        resolve();
      });

      proc.kill('SIGTERM');
    });
  }

  /**
   * Run one protocol-driven training by POSTing a {@link TrainerRequest} to `/trainer`. The transport timeout is the
   * request's own `timeoutSeconds` plus a 60 s margin. The sidecar checks `timeoutSeconds` between steps (snapshot
   * load, leakage audit, each inner-CV fold, the finalist refit, baselines and the holdout) and answers `failed` at stage
   * `timeout` at the first check past it; a step already running is not interrupted, so one fit can run past the
   * timeout. The client only times out when the sidecar process is gone or wedged, or a single step overruns the
   * margin. The answer
   * is checked against the contract before it is returned, never cast.
   * @throws {SidecarError} when the sidecar refuses the request (4xx) or fails (5xx)
   * @throws {TrainerResultMalformedError} when a 2xx answer is not a {@link TrainerResult}
   */
  async RunTrainer(req: TrainerRequest): Promise<TrainerResult> {
    this.assertRunning();
    const timeoutMs = (req.timeoutSeconds + MLSidecar.TrainerTimeoutMarginSeconds) * 1000;
    const answer = await this.httpPost<TrainerRequest, JsonValue>('/trainer', req, timeoutMs);
    const parsed = TrainerContract.ParseTrainerResult(answer);
    if (parsed.Ok === false) throw new TrainerResultMalformedError(parsed.Errors);
    return parsed.Value;
  }

  /**
   * Score 1..N rows by POSTing the artifact + frozen preprocessing to `/predict`.
   * @throws {SidecarError} when the sidecar responds with a non-2xx status
   */
  async Predict(req: PredictRequest, signal?: AbortSignal): Promise<PredictResponse> {
    this.assertRunning();
    return this.httpPost<PredictRequest, PredictResponse>('/predict', req, undefined, signal);
  }

  /**
   * Run one look of monitor procedure M by POSTing a {@link MonitorDriftRequest} to `/monitor/drift`: each input's z
   * against its training window, its empirical p against seeded no-drift replays at the look, and Benjamini–Hochberg
   * across the look's inputs at q(L) (D4-11: the sidecar computes every statistic). The answer is checked against the
   * contract before it is returned (the monitoring job stores it verbatim), never cast.
   * @throws {SidecarError} when the sidecar refuses the request (422: outside the contract) or fails (5xx)
   * @throws {MonitorDriftResponseMalformedError} when a 2xx answer is not a {@link MonitorDriftResponse}
   */
  async MonitorDrift(req: MonitorDriftRequest, signal?: AbortSignal): Promise<MonitorDriftResponse> {
    this.assertRunning();
    const answer = await this.httpPost<MonitorDriftRequest, JsonValue>('/monitor/drift', req, undefined, signal);
    const parsed = MonitoringResultSchemas.ParseMonitorDriftResponse(answer);
    if (parsed.Ok === false) throw new MonitorDriftResponseMalformedError(parsed.Errors);
    return parsed.Value;
  }

  /**
   * Find q(L) for a monitoring design by POSTing a {@link MonitorCalibrateRequest} to `/monitor/calibrate`: the
   * largest level whose any-alarm rate over L looks on seeded no-drift replays is at most the target, by bisection.
   * Operator API (D4-11): no job calls it; it is how an operator derives q(L) for a look design other than the shipped
   * 12-look (`MonitoringJobSpecs.DEFAULT_DRIFT_Q`) and 3-look ones, and the sidecar's calibration tests pin those two.
   * @throws {SidecarError} when the sidecar refuses the request (422: outside the contract) or fails (5xx)
   */
  async MonitorCalibrate(req: MonitorCalibrateRequest): Promise<MonitorCalibrateResponse> {
    this.assertRunning();
    return this.httpPost<MonitorCalibrateRequest, MonitorCalibrateResponse>('/monitor/calibrate', req);
  }

  /**
   * Profile a draft unit's development rows by POSTing a {@link ProfileRequest} to `/profile` (PR 5, A4; D5-32): per
   * field the single-feature inner-CV log-loss improvement over the dummy with its interval and a near-unique flag,
   * and the all-features GLM against the dummy on the same folds. The route reads only the body and writes nothing.
   * The answer is checked against the contract before it is returned, never cast.
   * @throws {SidecarError} when the sidecar refuses the request (422: outside the contract) or fails (5xx)
   * @throws {ProfileResponseMalformedError} when a 2xx answer is not a {@link ProfileResponse}
   */
  async Profile(req: ProfileRequest): Promise<ProfileResponse> {
    this.assertRunning();
    const answer = await this.httpPost<ProfileRequest, JsonValue>('/profile', req);
    const parsed = ProfileContract.ParseProfileResponse(answer);
    if (parsed.Ok === false) throw new ProfileResponseMalformedError(parsed.Errors);
    return parsed.Value;
  }

  /**
   * Solve a constrained linear or mixed-integer linear optimization problem by POSTing to `/quant/optimize`
   * (backed by SciPy HiGHS).
   * @throws {QuantRequestValidationError} when any numeric field is non-finite (`NaN`/`Infinity`) before serialization
   * @throws {SidecarError} when the sidecar refuses malformed input (400) or fails (5xx)
   */
  async OptimizePortfolio(req: QuantOptimizeRequest, signal?: AbortSignal): Promise<QuantOptimizeResponse> {
    this.assertRunning();
    validateQuantOptimizeRequest(req);
    return this.httpPost<QuantOptimizeRequest, QuantOptimizeResponse>('/quant/optimize', req, undefined, signal);
  }

  /**
   * Find the minimum Mahalanobis shock that breaches a weekly cash floor.
   * @throws {QuantRequestValidationError} for a non-finite numeric field before JSON serialization
   * @throws {SidecarError} when the sidecar refuses the request or fails
   */
  public async QuantReverseStress(req: QuantReverseStressRequest, signal?: AbortSignal): Promise<QuantReverseStressResponse> {
    this.assertRunning();
    validateQuantReverseStressRequest(req);
    return this.httpPost<QuantReverseStressRequest, QuantReverseStressResponse>('/quant/reverse-stress', req, undefined, signal);
  }

  /**
   * Sample a high-dimensional Sobol quasi-Monte Carlo sequence by POSTing to `/quant/sobol`
   * (backed by `scipy.stats.qmc.Sobol`), with optional Cholesky correlation and marginals.
   * @throws {QuantRequestValidationError} when any numeric field is non-finite (`NaN`/`Infinity`) before serialization
   * @throws {SidecarError} when the sidecar refuses malformed input (400) or fails (5xx)
   */
  async SampleSobolQmc(req: QuantSobolRequest, signal?: AbortSignal): Promise<QuantSobolResponse> {
    this.assertRunning();
    validateQuantSobolRequest(req);
    return this.httpPost<QuantSobolRequest, QuantSobolResponse>('/quant/sobol', req, undefined, signal);
  }

  /**
   * Check sidecar liveness via `GET /health`.
   * @throws {SidecarError} when the sidecar responds with a non-2xx status
   */
  async Health(): Promise<SidecarHealthResponse> {
    this.assertRunning();
    return this.httpGet<SidecarHealthResponse>('/health');
  }

  private assertRunning(): void {
    if (!this.IsRunning) {
      throw new Error('MLSidecar is not running. Call Start() first.');
    }
  }

  /**
   * Poll `/health` until the server accepts requests, bounded by startupTimeoutMs: each probe waits at most the time
   * left, so a sidecar that accepts connections but never answers (a stopped process) fails the start on time.
   */
  private async waitForReady(): Promise<void> {
    const deadline = Date.now() + this.startupTimeoutMs;
    const interval = 50;
    let lastError = '';
    while (Date.now() < deadline) {
      try {
        await this.httpGet<SidecarHealthResponse>('/health', Math.max(1, deadline - Date.now()));
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        await new Promise<void>((r) => setTimeout(r, interval));
      }
    }
    throw new Error(
      `predictive-studio-sidecar did not become ready within ${this.startupTimeoutMs}ms. ` +
      `last error: ${lastError}`
    );
  }

  private registerCleanup(): void {
    if (this.cleanupRegistered) return;
    this.cleanupRegistered = true;

    const cleanup = () => {
      if (this.process) {
        this.process.kill('SIGTERM');
        this.process = null;
        this.port = null;
      }
    };

    process.on('exit', cleanup);
    process.on('SIGINT', () => {
      cleanup();
      process.exit(0);
    });
    process.on('SIGTERM', () => {
      cleanup();
      process.exit(0);
    });
  }

  /** Resolve the request target — remote URL parts, or the managed host/port. */
  private requestTarget(): { protocol: 'http:' | 'https:'; hostname: string; port: number } {
    if (this.remoteUrl) {
      const parsed = new URL(this.remoteUrl);
      const protocol = parsed.protocol === 'https:' ? 'https:' : 'http:';
      const port = parsed.port ? parseInt(parsed.port, 10) : protocol === 'https:' ? 443 : 80;
      return { protocol, hostname: parsed.hostname, port };
    }
    return { protocol: 'http:', hostname: this.host, port: this.port! };
  }

  private httpPost<TBody, TResult>(reqPath: string, body: TBody, timeoutMs: number = this.requestTimeoutMs, signal?: AbortSignal): Promise<TResult> {
    const data = JSON.stringify(body);
    const target = this.requestTarget();
    return new Promise<TResult>((resolve, reject) => {
      const req = http.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port,
          path: reqPath,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(data),
          },
          timeout: timeoutMs,
          signal,
        },
        (res) => this.collectResponse<TResult>(res, reqPath, resolve, reject)
      );
      this.attachRequestHandlers(req, reqPath, reject, timeoutMs);
      req.write(data);
      req.end();
    });
  }

  private httpGet<T>(reqPath: string, timeoutMs: number = this.requestTimeoutMs): Promise<T> {
    const target = this.requestTarget();
    return new Promise<T>((resolve, reject) => {
      const req = http.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port,
          path: reqPath,
          method: 'GET',
          timeout: timeoutMs,
        },
        (res) => this.collectResponse<T>(res, reqPath, resolve, reject)
      );
      this.attachRequestHandlers(req, reqPath, reject, timeoutMs);
      req.end();
    });
  }

  /** Buffer the response, mapping non-2xx to {@link SidecarError} and parsing JSON. */
  private collectResponse<T>(
    res: http.IncomingMessage,
    reqPath: string,
    resolve: (value: T) => void,
    reject: (reason: Error) => void,
  ): void {
    const status = res.statusCode ?? 0;
    let responseBody = '';
    res.on('data', (chunk: Buffer) => {
      responseBody += chunk.toString();
    });
    res.on('end', () => {
      if (status < 200 || status >= 300) {
        reject(new SidecarError(status, responseBody));
        return;
      }
      try {
        resolve(JSON.parse(responseBody) as T);
      } catch {
        reject(new Error(`Failed to parse response from ${reqPath}: ${responseBody.slice(0, 200)}`));
      }
    });
  }

  private attachRequestHandlers(
    req: http.ClientRequest,
    reqPath: string,
    reject: (reason: Error) => void,
    timeoutMs: number = this.requestTimeoutMs,
  ): void {
    req.on('error', (err) => {
      reject(new Error(`HTTP request to predictive-studio-sidecar failed: ${err.message}`));
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Request to ${reqPath} timed out after ${timeoutMs}ms`));
    });
  }
}
