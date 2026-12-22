import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** One statement the MJ dialect refused to emit — a reported conversion gap. */
export interface MJUnhandledStatement {
  /** What the dialect saw (e.g. 'Command', 'Declare'). */
  kind: string;
  /** The offending T-SQL (possibly truncated by the dialect). */
  snippet: string;
}

/** Result of transpiling MemberJunction T-SQL to PostgreSQL via the MJ dialect. */
export interface MJPostgresTranspileResult {
  /** The emitted PostgreSQL statements, in order. */
  sql: string[];
  /** Statements the dialect refused to emit — never silently dropped. */
  unhandled: MJUnhandledStatement[];
  /**
   * Statements the dialect INTENTIONALLY discarded (batch-control noise, an actionless ALTER,
   * a swallowed routine `END`, …) — accounted, not vanished. Lets a consumer distinguish an
   * all-dropped empty output from true content loss (issue #3252 1d/reconciliation).
   */
  dropped?: MJUnhandledStatement[];
}

export interface MJPostgresTranspilerOptions {
  /**
   * Python interpreter to run the dialect with. Resolution order:
   * this option → `MJ_SQLGLOT_PYTHON` env var → `python3` on PATH.
   * The interpreter must have `sqlglot` installed (`pip install sqlglot`).
   */
  pythonPath?: string;
  /**
   * BIT/BOOLEAN columns declared OUTSIDE the SQL being transpiled (cross-file
   * registry, e.g. collected from the baselines), so seed INSERTs targeting those
   * tables get their 1/0 values coerced to TRUE/FALSE.
   */
  extraBitColumns?: readonly BitColumnRef[];
  /**
   * Per-invocation timeout in ms. Resolution order:
   * this option → `MJ_SQLGLOT_TIMEOUT_MS` env var → `120000` (baselines are large).
   * Must be a positive finite integer.
   */
  timeoutMs?: number;
}

/**
 * One entry in the cross-file BIT/BOOLEAN registry: a `[table, column]` pair, both LOWERCASED —
 * the wire shape the dialect emits from `--collect-bitcols` and reads back from
 * `MJ_EXTRA_BIT_COLS_FILE` (`[["entityfield","allowsnull"], …]`).
 *
 * Previously typed as `string[]`, which type-checked only because the value is passed straight
 * back out as JSON and never indexed — a `"Table.Column"` string would have serialized fine and
 * silently matched nothing.
 */
export type BitColumnRef = readonly [table: string, column: string];

/**
 * Default per-invocation Python sqlglot timeout (2 minutes): sufficient for standard migration files
 * while bounding hung subprocesses; overridable via `options.timeoutMs`, `--transpile-timeout`, or
 * `MJ_SQLGLOT_TIMEOUT_MS` for large Open App migrations (#5363).
 */
const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Resolve and validate the per-invocation timeout in milliseconds (#5363).
 * Precedence: `optionTimeoutMs` → `process.env.MJ_SQLGLOT_TIMEOUT_MS` → `120_000`.
 * Rejects non-positive, non-integer, NaN, or infinite values with a clear error naming the source.
 */
function resolveTimeoutMs(optionTimeoutMs: number | undefined): number {
  if (optionTimeoutMs !== undefined) {
    if (typeof optionTimeoutMs !== 'number' || !Number.isFinite(optionTimeoutMs) || !Number.isInteger(optionTimeoutMs) || optionTimeoutMs <= 0) {
      throw new Error(
        `MJPostgresTranspiler: invalid options.timeoutMs (${String(optionTimeoutMs)}). ` +
          'Must be a positive finite integer in milliseconds.',
      );
    }
    return optionTimeoutMs;
  }

  const rawEnv = process.env.MJ_SQLGLOT_TIMEOUT_MS;
  if (rawEnv !== undefined && rawEnv.trim() !== '') {
    const trimmed = rawEnv.trim();
    const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new Error(
        `MJPostgresTranspiler: invalid MJ_SQLGLOT_TIMEOUT_MS (${JSON.stringify(rawEnv)}). ` +
          'Must be a positive finite integer in milliseconds.',
      );
    }
    return parsed;
  }

  return DEFAULT_TIMEOUT_MS;
}

/** Runtime narrow for a registry entry parsed from the dialect's JSON output. */
function isBitColumnRef(v: unknown): v is BitColumnRef {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string';
}

/**
 * Resolve the MJ dialect script path.
 * When running from dist/ the path is ../src/python/mj_postgres.py
 * When running from src/ (e.g. vitest) the path is ./python/mj_postgres.py
 */
function resolveDialectPath(): string {
  const candidates = [
    path.resolve(__dirname, '..', 'src', 'python', 'mj_postgres.py'), // from dist/
    path.resolve(__dirname, 'python', 'mj_postgres.py'),              // from src/ (vitest)
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]; // fail at spawn time with a clear error
}

/**
 * One-shot transpiler for MemberJunction T-SQL → PostgreSQL via the MJ sqlglot
 * dialect (`mj_postgres.py`). Unlike `SqlGlotClient` (a long-lived FastAPI
 * microservice for generic dialect conversion), this invokes the dialect script
 * directly per call — deterministic, no server lifecycle, suited to CLI batch
 * conversion where each migration is transpiled exactly once.
 *
 * The dialect's contract: every input statement is either emitted as PostgreSQL
 * or reported in `unhandled` — never silently dropped.
 *
 * @example
 * ```ts
 * const transpiler = new MJPostgresTranspiler({ extraBitColumns: bitCols });
 * const result = await transpiler.transpile(keptTsql);
 * // result.sql → PG statements; result.unhandled → gaps to surface
 * ```
 */
export class MJPostgresTranspiler {
  private readonly pythonPath: string;
  private readonly dialectPath: string;
  private extraBitColumns: BitColumnRef[];
  private readonly timeoutMs: number;
  /** Lazily-written temp file holding the bit-col registry JSON. `undefined` = not yet computed, `null` = none. */
  private bitColsFile: string | null | undefined;

  constructor(options?: MJPostgresTranspilerOptions) {
    this.pythonPath = options?.pythonPath ?? process.env.MJ_SQLGLOT_PYTHON ?? 'python3';
    this.dialectPath = resolveDialectPath();
    this.extraBitColumns = [...(options?.extraBitColumns ?? [])];
    this.timeoutMs = resolveTimeoutMs(options?.timeoutMs);
  }

  /** Effective per-invocation timeout in milliseconds. */
  public get TimeoutMs(): number {
    return this.timeoutMs;
  }

  /**
   * Serialize the cross-file BIT registry to a temp file and hand the dialect its
   * PATH (via `MJ_EXTRA_BIT_COLS_FILE`), never the JSON itself. The registry grows
   * with the schema (every baseline's BIT columns); passed inline as the
   * `MJ_EXTRA_BIT_COLS` env var it exceeds the OS single-arg/env limit (Linux
   * `MAX_ARG_STRLEN`, 128 KB) once baselines accumulate, and `spawn` fails with
   * `E2BIG`. A file path is a few bytes, so there is no ceiling. Written once and
   * reused across calls; removed on process exit.
   */
  private getBitColsFile(): string | null {
    if (this.bitColsFile !== undefined) return this.bitColsFile;
    if (this.extraBitColumns.length === 0) {
      this.bitColsFile = null;
      return null;
    }
    // A fresh private directory (mode 0700): a predictable name in the shared temp dir could be
    // pre-created or symlinked by another local user.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mj-extra-bitcols-'));
    const file = path.join(dir, 'bitcols.json');
    writeFileSync(file, JSON.stringify(this.extraBitColumns), 'utf8');
    process.once('exit', () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort cleanup */
      }
    });
    this.bitColsFile = file;
    return file;
  }

  /**
   * Extend the cross-file BIT/BOOLEAN registry after construction.
   *
   * The constructor registry is collected from the migration set's own baseline, which declares
   * the tables that set DECLARES — never MJ core's. An Open App migration that seeds
   * `__mj.EntityField` therefore had no type information for `AllowsNull` / `IsVirtual` /
   * `IsPrimaryKey`, so BIT `0`/`1` passed through to a PostgreSQL BOOLEAN column and the statement
   * failed with `column "X" is of type boolean but expression is of type integer` (issue #3839).
   *
   * Callers that hold a live PostgreSQL connection — `--bake-codegen` requires one — can supply
   * the authoritative set from `information_schema`, which is both complete and correct for the
   * core version actually installed, unlike a checked-in map that goes stale as columns are added.
   *
   * Must be called before the first `transpile()`: the registry file is materialised lazily and
   * cached, so this invalidates that cache to keep late additions honest rather than silently
   * ignored.
   */
  AddExtraBitColumns(columns: readonly BitColumnRef[]): void {
    if (columns.length === 0) return;
    const seen = new Map<string, BitColumnRef>();
    for (const c of [...this.extraBitColumns, ...columns]) seen.set(`${c[0]}\u0000${c[1]}`, c);
    this.extraBitColumns = [...seen.values()];
    this.bitColsFile = undefined;
  }

  /** @deprecated Use {@link AddExtraBitColumns}. */
  addExtraBitColumns(columns: readonly BitColumnRef[]): void {
    return this.AddExtraBitColumns(columns);
  }

  /** Transpile T-SQL to PostgreSQL. Statements the dialect can't emit land in `unhandled`. */
  async Transpile(tsql: string): Promise<MJPostgresTranspileResult> {
    const stdout = await this.runDialect([], tsql);
    const parsed = JSON.parse(stdout) as MJPostgresTranspileResult;
    if (!Array.isArray(parsed.sql) || !Array.isArray(parsed.unhandled)) {
      throw new Error(`MJPostgresTranspiler: unexpected dialect output shape: ${stdout.slice(0, 200)}`);
    }
    return parsed;
  }

  /** @deprecated Use {@link Transpile}. */
  async transpile(tsql: string): Promise<MJPostgresTranspileResult> {
    return this.Transpile(tsql);
  }

  /**
   * Collect the BIT/BOOLEAN column registry (`Table.Column` pairs) declared in the
   * given SQL — used to build the cross-file registry from baselines before
   * transpiling individual migrations.
   */
  async CollectBitColumns(sql: string): Promise<BitColumnRef[]> {
    const stdout = await this.runDialect(['--collect-bitcols'], sql);
    const parsed: unknown = JSON.parse(stdout);
    if (!Array.isArray(parsed) || !parsed.every(isBitColumnRef)) {
      throw new Error(`MJPostgresTranspiler: unexpected --collect-bitcols output: ${stdout.slice(0, 200)}`);
    }
    return parsed;
  }

  /** @deprecated Use {@link CollectBitColumns}. */
  async collectBitColumns(sql: string): Promise<BitColumnRef[]> {
    return this.CollectBitColumns(sql);
  }

  /** Verify the interpreter + sqlglot are available; throws with install guidance if not. */
  async Preflight(): Promise<void> {
    await this.runDialect([], 'SELECT 1;');
  }

  /** @deprecated Use {@link Preflight}. */
  async preflight(): Promise<void> {
    return this.Preflight();
  }

  private runDialect(args: string[], stdin: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const bitColsFile = this.getBitColsFile();
      const proc = spawn(this.pythonPath, [this.dialectPath, ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          // Pass the registry by file path (see getBitColsFile) — never inline, to
          // avoid `spawn E2BIG` when the registry outgrows the OS env-size limit.
          ...(bitColsFile ? { MJ_EXTRA_BIT_COLS_FILE: bitColsFile } : {}),
        },
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          proc.kill('SIGKILL');
          reject(
            new Error(
              `MJPostgresTranspiler: dialect invocation timed out after ${this.timeoutMs}ms. ` +
                'Increase it via --transpile-timeout <ms> or MJ_SQLGLOT_TIMEOUT_MS.',
            ),
          );
        }
      }, this.timeoutMs);

      proc.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
      proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });

      proc.on('error', (err: NodeJS.ErrnoException) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(
          err.code === 'ENOENT'
            ? new Error(
                `MJPostgresTranspiler: Python interpreter '${this.pythonPath}' not found. ` +
                  'Install Python 3.10+ and set MJ_SQLGLOT_PYTHON to its path (or ensure python3 is on PATH).',
              )
            : new Error(`MJPostgresTranspiler: failed to spawn dialect: ${err.message}`),
        );
      });

      proc.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (code === 0) {
          resolve(stdout);
          return;
        }
        if (/ModuleNotFoundError.*sqlglot/.test(stderr)) {
          reject(
            new Error(
              `MJPostgresTranspiler: the interpreter '${this.pythonPath}' has no sqlglot module. ` +
                `Install it with: ${this.pythonPath} -m pip install 'sqlglot>=27'`,
            ),
          );
          return;
        }
        reject(
          new Error(
            `MJPostgresTranspiler: dialect exited with code ${code}.` +
              (stderr ? `\nstderr: ${stderr.slice(0, 500)}` : ''),
          ),
        );
      });

      proc.stdin.write(stdin);
      proc.stdin.end();
    });
  }
}
